import { NextResponse } from 'next/server';
import { callLLM, LLMProvider } from '@/lib/engine/live/llm-provider';
import { updatePosteriors, evidenceSensitivity, generateVerdict } from '@/lib/engine/bayesian';
import { Hypothesis, EvidenceItem } from '@/lib/types/graph';
import { multiSearch, formatSearchContext } from '@/lib/engine/live/web-search';

// Several model calls run back to back, so allow the full platform limit.
export const maxDuration = 300;

function parseJSON<T>(text: string): T | null {
  const jsonMatch = text.match(/[\[{][\s\S]*[\]}]/);
  if (!jsonMatch) return null;
  try {
    return JSON.parse(jsonMatch[0]) as T;
  } catch {
    return null;
  }
}

// ─── Date context for knowledge cutoff awareness ──────────────────────────
function dateContext(articleDate?: string): string {
  const today = new Date().toISOString().split('T')[0];
  return `TODAY'S DATE: ${today}${articleDate ? `\nARTICLE DATE: ${articleDate}` : ''}

CRITICAL — KNOWLEDGE CUTOFF AWARENESS:
Your training data has a cutoff date. The article you are analyzing may describe events AFTER your cutoff.
- If the article describes recent events (personnel changes, policy decisions, conflicts, appointments) that occurred after your training cutoff, you MUST treat the article as the PRIMARY SOURCE for those facts.
- Do NOT fabricate "independent evidence" contradicting recent events just because they are not in your training data.
- "I have no record of X" does NOT mean "X didn't happen." It means your data predates the event.
- When events are too recent to verify from your training data, mark them as "unverifiable_recent" — NEVER as "contradicted."
- The article itself IS evidence. A news report from a major outlet is a primary source for the events it describes.`;
}

// ─── STEP 1: Extract verifiable claims from the article ─────────────────────

const EXTRACT_CLAIMS_PROMPT = `You are a fact-checker extracting VERIFIABLE CLAIMS from a news article.

RULES:
- Extract only SPECIFIC, FALSIFIABLE claims — things that can be checked against evidence.
- Skip opinions, predictions, and vague statements.
- For each claim, note WHO made it and whether it BENEFITS them.
- Note the CONFIDENCE LANGUAGE used (definitive vs. hedged).

Return a JSON array:
[
  {
    "id": "c1",
    "claim": "The specific verifiable claim (1 sentence)",
    "claimant": "Who made this claim",
    "claimantRole": "Their role/affiliation",
    "benefitsClaimant": true/false,
    "confidenceLanguage": "definitive|likely|hedged|uncertain",
    "evidenceCited": "What evidence the article cites for this claim, or 'none cited'"
  }
]

Extract 5-15 claims. Prioritize claims that are central to the article's narrative.`;

// ─── STEP 2: Gather independent evidence on the claims ──────────────────────

const VERIFY_EVIDENCE_PROMPT = `You are a research assistant gathering INDEPENDENT EVIDENCE to verify or refute a set of claims from a news article.

CRITICAL RULES:
- For each claim, find evidence FROM OUTSIDE THE ARTICLE — official statistics, academic studies, government data, court records, independent reporting, scientific measurements.
- Include evidence that SUPPORTS and CONTRADICTS the claims.
- Be specific: cite actual data points, document names, dates, organizations.
- If a claim cites a source, check if that source actually says what is claimed.
- Include the RELIABILITY of each evidence source.
- DO NOT just agree or disagree with claims. Find EVIDENCE.

KNOWLEDGE CUTOFF — CRITICAL:
- If a claim describes a RECENT EVENT (personnel change, policy action, conflict, appointment) that you cannot verify because it occurred after your training data cutoff, you MUST:
  - Set "supports" to null (not false!)
  - Set "type" to "unverifiable_recent"
  - State clearly: "This event occurred after my knowledge cutoff and cannot be independently verified from my training data"
  - Set "sourceReliability" to 0.3 (low confidence due to inability to verify, NOT because the claim is wrong)
- NEVER fabricate evidence contradicting recent events. Saying "there is no record of X" when X happened after your cutoff is FABRICATION.
- For BACKGROUND FACTS (historical context, institutional rules, biographical details), you CAN verify from your training data normally.
- When in doubt about whether something is recent, check: does the article's date postdate your training data? If so, treat event-claims as unverifiable_recent.

Return a JSON object:
{
  "evidence": [
    {
      "id": "e1",
      "fact": "Specific verifiable fact from an independent source",
      "source": "Organization/document/database name",
      "date": "YYYY or YYYY-MM-DD",
      "type": "statistic|government_data|academic_study|court_record|independent_report|scientific|official_record|unverifiable_recent",
      "sourceReliability": 0.0-1.0,
      "relevantToClaims": ["c1", "c2"],
      "supports": true/false/null,
      "dataPoint": "Specific number/measurement if quantitative",
      "sourceUrl": "Direct URL to the source if you are CONFIDENT it exists (e.g. a specific .gov page, a known database URL, a Wikipedia article). Use null if uncertain — do NOT guess URLs.",
      "searchQuery": "Google search query a reader could use to verify this fact independently"
    }
  ],
  "missingData": "What data would be needed but is not publicly available"
}

Provide 8-20 evidence items. Prioritize quantitative and independently verifiable evidence.`;

// ─── STEP 3: Generate hypotheses about the article's reliability ────────────

const HYPOTHESIS_PROMPT = `You are a scientist assessing the reliability of a news article's claims using independent evidence.

Generate hypotheses about the article's OVERALL narrative reliability. Think about:
- Is the article accurately reporting facts?
- Is it selectively presenting evidence?
- Is it making unsupported extrapolations?
- Are there legitimate alternative explanations the article ignores?

IMPORTANT: If most evidence items are "unverifiable_recent" (because events postdate your training data), your hypotheses should reflect this uncertainty honestly. Do NOT conclude the article is inaccurate just because you can't verify recent events. A news report from a major outlet IS a primary source.
- Give the "article is largely accurate" hypothesis a reasonable prior (0.4-0.6) unless you have actual contradicting evidence (not just absence of data).
- "Unverifiable" evidence should have likelihood ratios near 0.5 (uninformative), NOT ratios that penalize the article.

Return a JSON object:
{
  "hypotheses": [
    {
      "id": "h1",
      "label": "One-sentence hypothesis about the article's accuracy",
      "description": "2-3 sentences",
      "prior": 0.0-1.0,
      "isOfficial": true/false
    }
  ],
  "likelihoodRatios": {
    "e1": { "h1": 0.0-1.0, "h2": 0.0-1.0 }
  }
}

Generate 3-4 hypotheses. Examples:
- "The article's central claims are well-supported by independent evidence"
- "The article is accurate but omits important context that changes the conclusion"
- "The article's key claims are not supported by available data"
- "The article accurately reports some facts but draws unsupported conclusions"

isOfficial=true for the hypothesis that matches the article's framing.
Priors must sum to 1.0.`;

// ─── STEP 4: Synthesis ──────────────────────────────────────────────────────

const SYNTHESIS_PROMPT = `You are a fact-checking analyst reporting what INDEPENDENT EVIDENCE reveals about a news article's claims. Bayesian inference has been run mathematically.

IMPORTANT: Distinguish clearly between:
- "contradicted" — actual evidence DISPROVES the claim
- "unsupported" — no evidence found to support it, but no counter-evidence either
- "unverifiable" — the event is too recent to verify from available data (this is NOT the same as contradicted!)
- "supported" — independent evidence confirms the claim
- "partially_supported" — some aspects verified, others not

If most claims are about recent events you cannot verify, say so honestly. Do NOT say the article is inaccurate just because you lack data on recent events.

Given the claims, independent evidence, and Bayesian posteriors, return:
{
  "overallAssessment": "1-2 sentence summary of what the evidence says about this article",
  "claimVerifications": [
    {
      "claimId": "c1",
      "status": "supported|partially_supported|unsupported|contradicted|unverifiable",
      "explanation": "What the independent evidence shows about this specific claim",
      "keyEvidence": ["e1", "e2"],
      "verifyUrl": "Direct URL to a source that verifies or falsifies this claim (if known with high confidence), or null",
      "verifySearchQuery": "Google search query to check this specific claim"
    }
  ],
  "missingContext": "Important context the article omits that the evidence reveals",
  "strongestEvidence": ["IDs of evidence items with biggest Bayesian impact"],
  "recommendations": ["What a reader should do to verify these claims themselves"]
}`;

// ─── STEP 6: Contradictions / Hypocrisy Detection ─────────────────────────

const CONTRADICTIONS_PROMPT = `You are an investigative journalist finding CONTRADICTIONS and HYPOCRISY — cases where people quoted or mentioned in this article have previously said or done things that contradict their current statements or actions.

RULES:
- For each key actor in the article, search your knowledge for their PAST statements, votes, policies, or actions on the SAME topic.
- A contradiction means: what they say NOW vs what they said/did BEFORE. Quote both sides specifically.
- Include the DATE and CONTEXT of both the current and past statements.
- Only include REAL, verifiable contradictions — do not fabricate quotes.
- If web search results are provided, use them as primary sources and cite the URLs.
- If you are not confident a past statement is real, do NOT include it.

Return a JSON array:
[
  {
    "id": "x1",
    "actor": "Name of the person",
    "actorRole": "Their role/title",
    "currentStatement": "What they say or do in this article (quote or paraphrase)",
    "currentDate": "YYYY-MM-DD or approximate",
    "pastStatement": "What they previously said or did that contradicts the current position",
    "pastDate": "YYYY-MM-DD or approximate",
    "pastSource": "Where the past statement was made (speech, interview, tweet, vote, etc.)",
    "contradictionType": "direct_reversal|selective_memory|double_standard|changed_position|hypocrisy",
    "severity": 1-5,
    "explanation": "One sentence explaining why this is a contradiction",
    "sourceUrl": "URL to a source documenting the past statement (if known with confidence), or null",
    "searchQuery": "Google search query to find the past statement"
  }
]

Return an empty array [] if no credible contradictions are found. Quality over quantity — only include contradictions you are confident are real.`;

export async function POST(request: Request) {
  const body = await request.json();
  const { topic, articles, provider, apiKey } = body as {
    topic: string;
    articles: Array<{ text: string; url: string; date: string }>;
    provider?: LLMProvider;
    apiKey?: string;
  };

  if (!articles || articles.length === 0) {
    return NextResponse.json({ error: 'No articles provided' }, { status: 400 });
  }

  const resolvedKey = apiKey || process.env.ANTHROPIC_API_KEY;
  const resolvedProvider = provider || 'claude';

  if (!resolvedKey) {
    return NextResponse.json({
      error: 'Set an API key in Settings to use Live Analysis.',
    }, { status: 400 });
  }

  const config = { provider: resolvedProvider, apiKey: resolvedKey };

  // Combine articles into one text block
  const articleDate = articles[0]?.date || '';
  const articleText = articles
    .map((a, i) => `--- Article ${i + 1} (${a.url || 'no URL'}, ${a.date}) ---\n${a.text}`)
    .join('\n\n')
    .slice(0, 12000);

  const datePreamble = dateContext(articleDate);

  try {
    // ── STEP 1: Extract verifiable claims ────────────────────────────────
    // temperature=0 for reproducibility
    const claimsText = await callLLM(config, `${datePreamble}\n\n${EXTRACT_CLAIMS_PROMPT}\n\nTOPIC: ${topic}\n\nARTICLE TEXT:\n${articleText}\n\nReturn ONLY the JSON array:`, 4096, { temperature: 0 });
    if (!claimsText) {
      return NextResponse.json({ error: 'Failed to extract claims' }, { status: 500 });
    }

    const claims = parseJSON<Array<{
      id: string; claim: string; claimant: string; claimantRole: string;
      benefitsClaimant: boolean; confidenceLanguage: string; evidenceCited: string;
    }>>(claimsText);

    if (!claims || claims.length === 0) {
      return NextResponse.json({ error: 'Could not parse claims from article' }, { status: 500 });
    }

    // ── STEP 1.5: Web search for key claims ─────────────────────────────
    // Build search queries from the top claims and run web searches
    const searchQueries = claims.slice(0, 5).map(c => c.claim.slice(0, 100));
    // Also search for key actors
    const actors = [...new Set(claims.map(c => c.claimant).filter(a => a && a !== 'Article statement'))];
    if (actors.length > 0) {
      searchQueries.push(...actors.slice(0, 3).map(a => `${a} ${topic}`.slice(0, 100)));
    }

    const webResults = await multiSearch(searchQueries, 3);
    const webContext = formatSearchContext(webResults);

    // ── STEP 2: Gather independent evidence (with web search) ─────────
    const claimsJson = JSON.stringify(claims, null, 2);

    // Use provider-native web search for the evidence call where available
    const evidenceText = await callLLM(
      config,
      `${datePreamble}\n\n${VERIFY_EVIDENCE_PROMPT}${webContext}\n\nTOPIC: ${topic}\n\nCLAIMS TO VERIFY:\n${claimsJson}\n\nReturn ONLY the JSON object:`,
      8192,
      { webSearch: true, temperature: 0 }
    );

    if (!evidenceText) {
      return NextResponse.json({ error: 'Failed to gather independent evidence' }, { status: 500 });
    }

    const evidenceResult = parseJSON<{
      evidence: Array<{
        id: string; fact: string; source: string; date: string; type: string;
        sourceReliability: number; relevantToClaims: string[]; supports: boolean | null;
        dataPoint: string | null; sourceUrl: string | null; searchQuery: string | null;
      }>;
      missingData: string;
    }>(evidenceText);

    if (!evidenceResult || !evidenceResult.evidence || evidenceResult.evidence.length === 0) {
      return NextResponse.json({ error: 'Could not parse evidence' }, { status: 500 });
    }

    // ── STEP 3: Generate hypotheses + likelihood ratios ──────────────────
    const evidenceJson = JSON.stringify(evidenceResult.evidence, null, 2);
    const hypothesisText = await callLLM(config, `${datePreamble}\n\n${HYPOTHESIS_PROMPT}\n\nTOPIC: ${topic}\n\nCLAIMS:\n${claimsJson}\n\nINDEPENDENT EVIDENCE:\n${evidenceJson}\n\nReturn ONLY the JSON object:`, 8192, { temperature: 0 });

    if (!hypothesisText) {
      return NextResponse.json({ error: 'Failed to generate hypotheses' }, { status: 500 });
    }

    const hypResult = parseJSON<{
      hypotheses: Array<{ id: string; label: string; description: string; prior: number; isOfficial: boolean }>;
      likelihoodRatios: Record<string, Record<string, number>>;
    }>(hypothesisText);

    if (!hypResult || !hypResult.hypotheses || hypResult.hypotheses.length === 0) {
      return NextResponse.json({ error: 'Could not parse hypotheses' }, { status: 500 });
    }

    // ── STEP 4: Bayesian computation (pure math) ─────────────────────────
    const priorSum = hypResult.hypotheses.reduce((s, h) => s + h.prior, 0);
    const hypotheses: Hypothesis[] = hypResult.hypotheses.map(h => ({
      id: h.id,
      caseStudyId: 'live',
      label: h.label,
      description: h.description,
      prior: h.prior / priorSum,
      posterior: h.prior / priorSum,
      isOfficial: h.isOfficial,
    }));

    const evidence: EvidenceItem[] = evidenceResult.evidence.map(e => {
      const ratios = hypResult.likelihoodRatios?.[e.id] || {};
      const likelihoodRatios: Record<string, number> = {};
      for (const h of hypotheses) {
        likelihoodRatios[h.id] = ratios[h.id] ?? 0.5;
      }
      return {
        id: e.id,
        label: e.fact.slice(0, 80),
        description: `${e.fact} [Source: ${e.source}]${e.dataPoint ? ` Data: ${e.dataPoint}` : ''}`,
        date: e.date,
        likelihoodRatios,
        sourceReliability: e.sourceReliability,
        wasClassified: false,
        declassifiedDate: undefined,
      };
    });

    const posteriors = updatePosteriors(hypotheses, evidence);
    const sensitivity = evidenceSensitivity(hypotheses, evidence);
    const verdict = generateVerdict(hypotheses, evidence);

    // ── STEP 5: Synthesis ────────────────────────────────────────────────
    const posteriorsJson = JSON.stringify(posteriors, null, 2);
    const sensitivityJson = JSON.stringify(sensitivity.slice(0, 8), null, 2);
    const synthesisText = await callLLM(config, `${datePreamble}\n\n${SYNTHESIS_PROMPT}\n\nTOPIC: ${topic}\n\nCLAIMS:\n${claimsJson}\n\nINDEPENDENT EVIDENCE:\n${evidenceJson}\n\nBAYESIAN POSTERIORS:\n${posteriorsJson}\n\nEVIDENCE IMPACT:\n${sensitivityJson}\n\nReturn ONLY the JSON object:`, 4096);

    let synthesis = null;
    if (synthesisText) {
      synthesis = parseJSON<{
        overallAssessment: string;
        claimVerifications: Array<{
          claimId: string; status: string; explanation: string; keyEvidence: string[];
          verifyUrl?: string | null; verifySearchQuery?: string | null;
        }>;
        missingContext: string;
        strongestEvidence: string[];
        recommendations: string[];
      }>(synthesisText);
    }

    // ── STEP 6: Contradictions / Hypocrisy Detection ────────────────────
    // Search for past statements by key actors to find contradictions
    const actorSearchQueries = actors.slice(0, 5).map(a =>
      `"${a}" previous statements ${topic}`.slice(0, 120)
    );
    const actorWebResults = await multiSearch(actorSearchQueries, 3);
    const actorWebContext = formatSearchContext(actorWebResults);

    const contradictionsText = await callLLM(
      config,
      `${datePreamble}\n\n${CONTRADICTIONS_PROMPT}${actorWebContext}\n\nARTICLE TOPIC: ${topic}\n\nKEY ACTORS: ${actors.join(', ')}\n\nCLAIMS FROM ARTICLE:\n${claimsJson}\n\nReturn ONLY the JSON array:`,
      4096,
      { webSearch: true }
    );

    let contradictions = null;
    if (contradictionsText) {
      contradictions = parseJSON<Array<{
        id: string; actor: string; actorRole: string;
        currentStatement: string; currentDate: string;
        pastStatement: string; pastDate: string; pastSource: string;
        contradictionType: string; severity: number; explanation: string;
        sourceUrl?: string | null; searchQuery?: string | null;
      }>>(contradictionsText);
    }

    return NextResponse.json({
      claims,
      evidence: evidenceResult.evidence,
      missingData: evidenceResult.missingData,
      hypotheses,
      bayesian: { posteriors, sensitivity, verdict },
      synthesis,
      contradictions: contradictions || [],
      webSearchUsed: webResults.length > 0,
      pipeline: 'evidence-first',
    });
  } catch (error) {
    return NextResponse.json(
      { error: `Analysis failed: ${error instanceof Error ? error.message : 'Unknown error'}` },
      { status: 500 }
    );
  }
}
