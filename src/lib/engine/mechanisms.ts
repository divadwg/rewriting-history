/**
 * Mechanism library: tested findings stored as typed links that can be
 * composed into chains.
 *
 * The idea is borrowed from compositional approaches to scientific discovery,
 * where each law carries typed inputs, typed outputs and a domain of validity,
 * and two laws compose only if the first one's output lies inside the second
 * one's domain. Here a link says "A leads to B, for these actors, in these
 * jurisdictions, over this period". Chains are built mechanically and checked
 * in code.
 *
 * What the check does and does not establish: it shows that a chain is well
 * formed (terms connect, domains overlap, no part has been refuted, required
 * conditions are present). It does not show the chain is true. A composed
 * chain is a candidate that still needs its own evidence and a prediction that
 * can fail.
 */

export type TermKind = 'rule' | 'behaviour' | 'market_state' | 'quantity' | 'event';

export interface Term {
  id: string;
  label: string;
  kind: TermKind;
}

/** Where and when a link holds. '*' matches anything. */
export interface Domain {
  jurisdictions: string[];
  actors: string[];
  /** Inclusive 'YYYY-MM' bounds; null means open-ended. */
  from: string | null;
  to: string | null;
}

export type LinkStatus = 'supported' | 'contested' | 'refuted' | 'proposed';

export interface LinkSource {
  title: string;
  url: string;
  grounding: 'fetched' | 'searched';
}

export interface Link {
  id: string;
  from: string;
  to: string;
  statement: string;
  /** '+' if more of A gives more of B, '-' if it gives less. */
  sign: '+' | '-';
  domain: Domain;
  status: LinkStatus;
  /** Posterior from the test that produced it; null for untested proposals. */
  confidence: number | null;
  /** Other terms that must hold for this link to operate. */
  requires?: string[];
  sources: LinkSource[];
  /** The claim test or scan that produced this link. */
  origin: string;
}

export interface Library {
  terms: Term[];
  links: Link[];
}

export interface Chain {
  links: Link[];
  domain: Domain;
  /** Product of sign along the chain. */
  sign: '+' | '-';
  /** Product of link confidences, which assumes the links fail independently. */
  confidence: number | null;
  /** 'verified' if every link is supported, 'conjecture' if any is proposed or contested. */
  kind: 'verified' | 'conjecture';
}

export type RejectReason = 'refuted_link' | 'domain_mismatch' | 'missing_requirement' | 'cycle';

export interface CompositionReport {
  /** Every connected path considered, before any check. */
  connected: number;
  rejected: Record<RejectReason, number>;
  chains: Chain[];
}

// ─── DOMAIN ARITHMETIC ──────────────────────────────────────────────────────

function intersectSets(a: string[], b: string[]): string[] {
  if (a.includes('*')) return b;
  if (b.includes('*')) return a;
  return a.filter(x => b.includes(x));
}

export function intersectDomains(a: Domain, b: Domain): Domain | null {
  const jurisdictions = intersectSets(a.jurisdictions, b.jurisdictions);
  const actors = intersectSets(a.actors, b.actors);
  // 'YYYY-MM' strings sort chronologically.
  const from = [a.from, b.from].filter((x): x is string => !!x).sort().pop() ?? null;
  const to = [a.to, b.to].filter((x): x is string => !!x).sort()[0] ?? null;
  if (jurisdictions.length === 0 || actors.length === 0) return null;
  if (from && to && from > to) return null;
  return { jurisdictions, actors, from, to };
}

// ─── COMPOSITION ────────────────────────────────────────────────────────────

/**
 * A term counts as established if some link that is not refuted and not merely
 * proposed leads to it, or if it is a starting point nothing leads to.
 */
function establishedTerms(lib: Library): Set<string> {
  const targets = new Set(lib.links.map(l => l.to));
  const established = new Set(lib.terms.filter(t => !targets.has(t.id)).map(t => t.id));
  for (const l of lib.links) {
    if (l.status === 'supported' || l.status === 'contested') established.add(l.to);
  }
  // A term reached only through refuted links is not established.
  for (const t of lib.terms) {
    const incoming = lib.links.filter(l => l.to === t.id);
    if (incoming.length > 0 && incoming.every(l => l.status === 'refuted' || l.status === 'proposed')) {
      established.delete(t.id);
    }
  }
  return established;
}

/** Check one candidate path. Returns the chain, or the reason it fails. */
export function checkChain(lib: Library, path: Link[]): Chain | RejectReason {
  if (new Set(path.map(l => l.from)).size !== path.length || path.some(l => l.to === path[0].from)) return 'cycle';
  if (path.some(l => l.status === 'refuted')) return 'refuted_link';

  let domain: Domain | null = path[0].domain;
  for (const l of path.slice(1)) {
    domain = domain && intersectDomains(domain, l.domain);
    if (!domain) return 'domain_mismatch';
  }
  if (!domain) return 'domain_mismatch';

  const established = establishedTerms(lib);
  const onPath = new Set(path.flatMap(l => [l.from, l.to]));
  for (const l of path) {
    for (const req of l.requires ?? []) {
      if (!established.has(req) && !onPath.has(req)) return 'missing_requirement';
    }
  }

  const sign = path.reduce((s, l) => (l.sign === '-' ? -s : s), 1) > 0 ? '+' : '-';
  const confidence = path.every(l => l.confidence !== null)
    ? path.reduce((p, l) => p * (l.confidence as number), 1)
    : null;
  const kind = path.every(l => l.status === 'supported') ? 'verified' : 'conjecture';
  return { links: path, domain, sign, confidence, kind };
}

/** Build every chain of two to `maxLength` links and keep those that pass. */
export function composeAll(lib: Library, maxLength = 4): CompositionReport {
  const report: CompositionReport = {
    connected: 0,
    rejected: { refuted_link: 0, domain_mismatch: 0, missing_requirement: 0, cycle: 0 },
    chains: [],
  };
  const outgoing = new Map<string, Link[]>();
  for (const l of lib.links) outgoing.set(l.from, [...(outgoing.get(l.from) ?? []), l]);

  const extend = (path: Link[]) => {
    if (path.length >= 2) {
      report.connected++;
      const result = checkChain(lib, path);
      if (typeof result === 'string') report.rejected[result]++;
      else report.chains.push(result);
    }
    if (path.length >= maxLength) return;
    for (const next of outgoing.get(path[path.length - 1].to) ?? []) {
      if (!path.includes(next)) extend([...path, next]);
    }
  };
  for (const l of lib.links) extend([l]);
  return report;
}

// ─── CANDIDATE SELECTION ────────────────────────────────────────────────────

/**
 * Chains worth turning into claims: the endpoints are not already joined by a
 * single link, and the chain is not a fragment of a longer passing chain that
 * starts at the same place. Longer compositions rank first, since they are the
 * ones least likely to have been stated by anyone.
 */
export function candidateChains(lib: Library, report: CompositionReport): Chain[] {
  const direct = new Set(lib.links.map(l => `${l.from}>${l.to}`));
  const key = (c: Chain) => c.links.map(l => l.id).join('>');
  const keys = report.chains.map(key);

  return report.chains
    .filter(c => !direct.has(`${c.links[0].from}>${c.links[c.links.length - 1].to}`))
    .filter(c => !keys.some(k => k !== key(c) && k.startsWith(key(c) + '>')))
    .sort((a, b) => b.links.length - a.links.length || (b.confidence ?? 0) - (a.confidence ?? 0));
}

/** The chain's two ends, for display. */
export function describeChain(lib: Library, chain: Chain): { from: Term; to: Term; steps: Term[] } {
  const term = (id: string) => lib.terms.find(t => t.id === id) ?? { id, label: id, kind: 'market_state' as TermKind };
  const steps = [term(chain.links[0].from), ...chain.links.map(l => term(l.to))];
  return { from: steps[0], to: steps[steps.length - 1], steps };
}
