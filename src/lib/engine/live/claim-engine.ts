/**
 * Claim test: checks a present-day contrarian claim against live sources.
 *
 * The historical pipeline asks one model to recall evidence, propose
 * hypotheses and score them, which works for well-documented history and
 * fails for current, niche claims. This one differs in three ways:
 *
 * 1. The claim is split into sub-claims that can each be checked on their own,
 *    so one doubtful link does not hide behind a single verdict.
 * 2. Evidence comes from a search-and-read pass, and an item only enters the
 *    maths if its URL is one the model demonstrably saw.
 * 3. A sub-claim with no admitted evidence is reported as untested, with the
 *    data that would settle it, instead of receiving a made-up probability.
 */

import { updatePosteriors } from '../bayesian';
import { EvidenceItem, Hypothesis } from '../../types/graph';
import { SeenSource, normalizeUrl } from './llm-provider';

// ─── TYPES ──────────────────────────────────────────────────────────────────

export type SubClaimKind = 'fact' | 'magnitude' | 'legal' | 'mechanism' | 'forecast';

export interface SubClaim {
  id: string;
  statement: string;
  kind: SubClaimKind;
  /** Does the overall claim fall if this one does? */
  necessary: boolean;
  /** Named datasets, filings or documents that could settle it. */
  checkAgainst: string[];
  /** The finding that would refute it. */
  killCondition: string;
}

export interface Decomposition {
  conventionalView: string;
  contrarianClaim: string;
  subClaims: SubClaim[];
}

/** How an evidence item's citation held up against what the model read. */
export type Grounding = 'fetched' | 'searched' | 'unverified';

export interface ClaimEvidence {
  id: string;
  subClaimId: string;
  fact: string;
  source: string;
  date: string;
  sourceUrl: string | null;
  dataPoint: string | null;
  direction: 'supports' | 'contradicts' | 'neutral';
  sourceReliability: number;
  grounding: Grounding;
  /** False when the item is shown but left out of the Bayesian update. */
  admitted: boolean;
  /** Reliability after grounding caps and same-source discounting. */
  weight: number;
}

export interface EvidenceBatch {
  subClaimId: string;
  evidence: ClaimEvidence[];
  /** Data the model looked for and could not find. */
  gaps: string[];
  /** False when the provider cannot report which pages it read. */
  sourcesTracked: boolean;
}

export type SubClaimStatus = 'supported' | 'contested' | 'refuted' | 'untested';

export interface SubClaimResult {
  subClaim: SubClaim;
  prior: number;
  priorReason: string;
  posterior: number;
  status: SubClaimStatus;
  /** Share of perturbed runs that kept the same status. */
  stability: number;
  /** Posterior if the prior had been 0.2, 0.5 or 0.8. */
  priorSweep: Array<{ prior: number; posterior: number }>;
  evidence: Array<ClaimEvidence & { pTrue: number; pFalse: number }>;
  gaps: string[];
}

export interface ClaimSynthesis {
  headline: string;
  overallRead: string;
  weakestLink: string | null;
  whatIsNew: string | null;
  nextData: string[];
  confidenceNote: string;
}

export interface ClaimTestResult {
  pipeline: 'claim-test';
  claim: string;
  decomposition: Decomposition;
  subClaims: SubClaimResult[];
  synthesis: ClaimSynthesis | null;
  sourcesTracked: boolean;
  model: string;
  testedAt: string;
}

// ─── PROMPTS ────────────────────────────────────────────────────────────────

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function buildDecomposePrompt(claim: string): string {
  return `Today is ${today()}. Someone wants to test a contrarian claim about the present-day world against public evidence. Your job is only to break it into parts that can each be checked separately. Do not judge whether it is true.

A good sub-claim is one proposition that a specific public document or dataset could confirm or refute: a legal rule, a quantity, who holds what, or a causal mechanism. Keep rumour and motive out; if part of the claim rests on something only insiders would know, state the observable consequence it would have instead. Mark a sub-claim as necessary when the overall claim fails without it.

THE CLAIM:
"${claim}"

Return only a JSON object:
{
  "conventionalView": "What most informed observers currently believe, in one or two sentences",
  "contrarianClaim": "The claim restated plainly in one or two sentences",
  "subClaims": [
    {
      "id": "s1",
      "statement": "One checkable proposition",
      "kind": "fact|magnitude|legal|mechanism|forecast",
      "necessary": true,
      "checkAgainst": ["Named regulator datasets, filings, statutes or reports that would settle it"],
      "killCondition": "The specific finding that would refute this"
    }
  ]
}

Use three to six sub-claims, ordered so that later ones build on earlier ones.`;
}

export function buildEvidencePrompt(claim: string, sub: SubClaim): string {
  return `Today is ${today()}. You are gathering evidence on one part of a larger claim. Search the web and open the most relevant primary sources: regulator and central bank publications, statistical releases, legal texts, company filings, academic papers. Press coverage is acceptable when it reports a specific figure or document, and weaker than the document itself.

Look just as hard for evidence against this proposition as for it. Finding nothing is a useful result, so say what you looked for and could not find instead of filling the gap from memory.

THE LARGER CLAIM (context only):
"${claim}"

THE PROPOSITION TO TEST:
"${sub.statement}"

Places that might settle it: ${sub.checkAgainst.join('; ') || 'not specified'}
It would be refuted by: ${sub.killCondition}

Every evidence item must cite the URL of a page you opened or that appeared in your search results during this task. Items citing anything else will be discarded, so leave out facts you only remember.

When you have finished, return only a JSON object:
{
  "evidence": [
    {
      "fact": "One specific finding, in one or two sentences, in your own words",
      "source": "Publisher and document title",
      "date": "YYYY-MM-DD or YYYY of the source",
      "sourceUrl": "https://...",
      "dataPoint": "The figure with units, or null",
      "direction": "supports|contradicts|neutral",
      "sourceReliability": 0.0
    }
  ],
  "gaps": ["A dataset or document you looked for and could not find or open"]
}

sourceReliability runs from 0 to 1: about 0.9 for official statistics and legal texts, 0.7 for a company's own filings or reputable research, 0.5 for press reports, lower for commentary. Return at most eight items, and an empty list if nothing relevant turned up.`;
}

export function buildLikelihoodPrompt(decomposition: Decomposition, batches: EvidenceBatch[]): string {
  const blocks = decomposition.subClaims.map(sub => {
    const items = (batches.find(b => b.subClaimId === sub.id)?.evidence ?? []).filter(e => e.admitted);
    const lines = items.length
      ? items.map(e => `  - ${e.id}: ${e.fact}${e.dataPoint ? ` [${e.dataPoint}]` : ''} (${e.source}, ${e.date})`).join('\n')
      : '  (no evidence found)';
    return `${sub.id} [${sub.kind}]: ${sub.statement}\n${lines}`;
  }).join('\n\n');

  return `Today is ${today()}. Below are propositions and the evidence gathered for each. For each proposition give a prior, and for each evidence item give two likelihoods. The Bayesian update is computed separately, so do not try to steer it toward a conclusion.

Prior: how often a proposition of this kind turns out true before looking at any of this evidence. A claim that a very large or unusual thing has gone unnoticed deserves a lower prior than a claim about a well-documented pattern.

Likelihoods: pTrue is the probability of seeing this evidence if the proposition is true, pFalse the probability of seeing it if the proposition is false. Evidence you would expect to see either way should get similar values. Only evidence that would be surprising under one of the two should get values far apart.

${blocks}

Return only a JSON object:
{
  "priors": { "s1": { "prior": 0.0, "reason": "One sentence" } },
  "likelihoods": { "s1-e1": { "pTrue": 0.0, "pFalse": 0.0 } }
}`;
}

export function buildSynthesisPrompt(claim: string, decomposition: Decomposition, results: SubClaimResult[]): string {
  const summary = results.map(r => ({
    id: r.subClaim.id,
    statement: r.subClaim.statement,
    necessary: r.subClaim.necessary,
    status: r.status,
    prior: Number(r.prior.toFixed(2)),
    posterior: Number(r.posterior.toFixed(2)),
    stability: Number(r.stability.toFixed(2)),
    evidence: r.evidence.filter(e => e.admitted).map(e => ({
      fact: e.fact, dataPoint: e.dataPoint, source: e.source, direction: e.direction,
    })),
    gaps: r.gaps,
  }));

  return `Today is ${today()}. A contrarian claim was split into parts, evidence was gathered from live sources for each part, and a Bayesian update was run. Report what that process found. Follow the numbers: do not rescue the claim where the evidence went against it, and do not dismiss it where a part held up. A part marked untested had no admissible evidence, which is different from being false.

THE CLAIM:
"${claim}"

CONVENTIONAL VIEW:
${decomposition.conventionalView}

RESULTS BY PART:
${JSON.stringify(summary, null, 2)}

Return only a JSON object:
{
  "headline": "One plain sentence on where the claim stands",
  "overallRead": "Three or four sentences: which parts held, which did not, and what follows for the claim as a whole",
  "weakestLink": "The id of the necessary part the claim most depends on that is least supported, or null",
  "whatIsNew": "Anything the evidence showed that the conventional view misses, or null",
  "nextData": ["A specific dataset, filing or document that would move an untested or contested part, and what to look for in it"],
  "confidenceNote": "One or two sentences on how far to trust this result and why"
}`;
}

// ─── GROUNDING ──────────────────────────────────────────────────────────────

/** A page that only showed up in search results was not read in full. */
const SEARCH_ONLY_RELIABILITY_CAP = 0.6;
/** Used when the provider cannot say which pages it read. */
const UNTRACKED_RELIABILITY_CAP = 0.5;
/** Repeat items from one page are not independent observations. */
const SAME_SOURCE_DISCOUNT = 0.5;

interface RawEvidence {
  fact?: string;
  source?: string;
  date?: string;
  sourceUrl?: string | null;
  dataPoint?: string | null;
  direction?: string;
  sourceReliability?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Check each item's citation against the pages the model saw, then decide
 * whether it enters the update and with what weight.
 */
export function groundEvidence(
  subClaimId: string,
  raw: RawEvidence[],
  seen: SeenSource[],
  sourcesTracked: boolean,
): ClaimEvidence[] {
  const seenByUrl = new Map(seen.map(s => [normalizeUrl(s.url), s.via]));
  const usesPerUrl = new Map<string, number>();

  return raw
    .filter(r => typeof r.fact === 'string' && r.fact.trim().length > 0)
    .map((r, i) => {
      const url = typeof r.sourceUrl === 'string' && r.sourceUrl.startsWith('http') ? r.sourceUrl : null;
      const key = url ? normalizeUrl(url) : null;
      const stated = clamp(typeof r.sourceReliability === 'number' ? r.sourceReliability : 0.5, 0, 1);

      let grounding: Grounding = 'unverified';
      if (key && seenByUrl.has(key)) grounding = seenByUrl.get(key)!;

      let admitted: boolean;
      let weight: number;
      if (!sourcesTracked) {
        // No record of what was read: keep cited items at reduced weight.
        admitted = !!url;
        weight = Math.min(stated, UNTRACKED_RELIABILITY_CAP);
      } else if (grounding === 'fetched') {
        admitted = true;
        weight = stated;
      } else if (grounding === 'searched') {
        admitted = true;
        weight = Math.min(stated, SEARCH_ONLY_RELIABILITY_CAP);
      } else {
        admitted = false;
        weight = 0;
      }

      if (admitted && key) {
        const prior = usesPerUrl.get(key) ?? 0;
        usesPerUrl.set(key, prior + 1);
        if (prior > 0) weight *= SAME_SOURCE_DISCOUNT;
      }

      const direction = r.direction === 'supports' || r.direction === 'contradicts' ? r.direction : 'neutral';
      return {
        id: `${subClaimId}-e${i + 1}`,
        subClaimId,
        fact: r.fact!.trim(),
        source: r.source?.trim() || 'Unknown source',
        date: r.date?.toString() || '',
        sourceUrl: url,
        dataPoint: r.dataPoint ? String(r.dataPoint) : null,
        direction,
        sourceReliability: stated,
        grounding,
        admitted,
        weight,
      } satisfies ClaimEvidence;
    });
}

// ─── BAYESIAN ASSESSMENT ────────────────────────────────────────────────────

const PERTURBATION_TRIALS = 40;
const SUPPORTED_AT = 0.75;
const REFUTED_AT = 0.25;

function statusFor(posterior: number, admittedCount: number): SubClaimStatus {
  if (admittedCount === 0) return 'untested';
  if (posterior >= SUPPORTED_AT) return 'supported';
  if (posterior <= REFUTED_AT) return 'refuted';
  return 'contested';
}

function posteriorTrue(
  prior: number,
  items: Array<{ id: string; pTrue: number; pFalse: number; weight: number }>,
): number {
  const hypotheses: Hypothesis[] = [
    { id: 'true', caseStudyId: 'claim-test', label: 'true', description: '', prior, posterior: prior, isOfficial: false },
    { id: 'false', caseStudyId: 'claim-test', label: 'false', description: '', prior: 1 - prior, posterior: 1 - prior, isOfficial: true },
  ];
  const evidence: EvidenceItem[] = items.map(e => ({
    id: e.id,
    label: e.id,
    description: '',
    date: '',
    likelihoodRatios: { true: e.pTrue, false: e.pFalse },
    sourceReliability: e.weight,
    wasClassified: false,
  }));
  return updatePosteriors(hypotheses, evidence).find(h => h.id === 'true')?.posterior ?? prior;
}

export interface LikelihoodAnswer {
  priors?: Record<string, { prior?: number; reason?: string }>;
  likelihoods?: Record<string, { pTrue?: number; pFalse?: number }>;
}

/** Pure maths: turn priors and likelihoods into a result for each sub-claim. */
export function assessSubClaims(
  decomposition: Decomposition,
  batches: EvidenceBatch[],
  answer: LikelihoodAnswer,
): SubClaimResult[] {
  return decomposition.subClaims.map(sub => {
    const batch = batches.find(b => b.subClaimId === sub.id);
    const prior = clamp(answer.priors?.[sub.id]?.prior ?? 0.5, 0.05, 0.95);

    const evidence = (batch?.evidence ?? []).map(e => {
      const l = answer.likelihoods?.[e.id];
      return {
        ...e,
        // An item the scorer skipped is treated as uninformative.
        pTrue: clamp(l?.pTrue ?? 0.5, 0.02, 0.98),
        pFalse: clamp(l?.pFalse ?? 0.5, 0.02, 0.98),
      };
    });
    const admitted = evidence.filter(e => e.admitted);

    const posterior = posteriorTrue(prior, admitted);
    const status = statusFor(posterior, admitted.length);

    // Does the status survive ±15% noise on every likelihood?
    let held = 0;
    for (let t = 0; t < PERTURBATION_TRIALS; t++) {
      const noisy = admitted.map(e => ({
        ...e,
        pTrue: clamp(e.pTrue * (0.85 + Math.random() * 0.3), 0.02, 0.98),
        pFalse: clamp(e.pFalse * (0.85 + Math.random() * 0.3), 0.02, 0.98),
      }));
      if (statusFor(posteriorTrue(prior, noisy), admitted.length) === status) held++;
    }

    return {
      subClaim: sub,
      prior,
      priorReason: answer.priors?.[sub.id]?.reason ?? '',
      posterior,
      status,
      stability: held / PERTURBATION_TRIALS,
      priorSweep: [0.2, 0.5, 0.8].map(p => ({ prior: p, posterior: posteriorTrue(p, admitted) })),
      evidence,
      gaps: batch?.gaps ?? [],
    };
  });
}

// ─── EXAMPLES ───────────────────────────────────────────────────────────────

export const SUGGESTED_CLAIMS = [
  {
    claim: 'The conventional view is that the US Treasury bill and repo market is functioning normally. The contrarian view is that French banks carry an underappreciated exposure of around $1 trillion, because French rules allow the same Treasury collateral to be reused many times in non-centrally cleared bilateral repo, and a rule change would force them to buy large amounts of T-bills.',
    hint: 'OFR bilateral repo data, money market fund filings, bank Pillar 3 disclosures',
  },
  {
    claim: 'The conventional view is that the Bundesbank is the most influential national central bank in the Eurosystem. The contrarian view is that the Banque de France has more operational power because it runs the pricing and valuation of the collateral the ECB lends against.',
    hint: 'ECB collateral framework documents, Eurosystem pricing hub, national central bank annual reports',
  },
];
