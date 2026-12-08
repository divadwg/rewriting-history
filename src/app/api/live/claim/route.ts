import { NextResponse } from 'next/server';
import { callLLMDetailed, LLMConfig, LLMProvider } from '@/lib/engine/live/llm-provider';
import {
  assessSubClaims,
  buildDecomposePrompt,
  buildEvidencePrompt,
  buildLikelihoodPrompt,
  buildSynthesisPrompt,
  ClaimSynthesis,
  ClaimTestResult,
  Decomposition,
  EvidenceBatch,
  groundEvidence,
  LikelihoodAnswer,
  SubClaim,
  SubClaimKind,
} from '@/lib/engine/live/claim-engine';

// Each step is its own request so the browser can show real progress and no
// single request has to outlast the platform's time limit.
export const maxDuration = 300;

const MAX_SUB_CLAIMS = 6;
const KINDS: SubClaimKind[] = ['fact', 'magnitude', 'legal', 'mechanism', 'forecast'];

function parseJSON<T>(text: string | null): T | null {
  if (!text) return null;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as T;
  } catch {
    return null;
  }
}

function fail(message: string, status = 500) {
  return NextResponse.json({ error: message }, { status });
}

interface Body {
  step?: 'decompose' | 'evidence' | 'assess';
  claim?: string;
  subClaim?: SubClaim;
  decomposition?: Decomposition;
  batches?: EvidenceBatch[];
  provider?: LLMProvider;
  apiKey?: string;
}

export async function POST(request: Request) {
  const body = (await request.json()) as Body;
  const claim = body.claim?.trim() ?? '';

  const apiKey = body.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail('No API key provided. Set one in the Settings menu.', 400);
  if (claim.length < 20) return fail('Describe the claim in a sentence or two.', 400);

  const config: LLMConfig = { provider: body.provider || 'claude', apiKey };

  try {
    switch (body.step) {
      case 'decompose':
        return await decompose(config, claim);
      case 'evidence':
        if (!body.subClaim?.id || !body.subClaim.statement) return fail('Missing sub-claim.', 400);
        return await gatherEvidence(config, claim, body.subClaim);
      case 'assess':
        if (!body.decomposition?.subClaims?.length) return fail('Missing decomposition.', 400);
        return await assess(config, claim, body.decomposition, body.batches ?? []);
      default:
        return fail('Unknown step.', 400);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Claim test failed');
  }
}

async function decompose(config: LLMConfig, claim: string) {
  const { text } = await callLLMDetailed(config, buildDecomposePrompt(claim), 4096, { effort: 'medium' });
  const parsed = parseJSON<Decomposition>(text);
  if (!parsed?.subClaims?.length) return fail('Could not break the claim into checkable parts.');

  const decomposition: Decomposition = {
    conventionalView: parsed.conventionalView ?? '',
    contrarianClaim: parsed.contrarianClaim ?? claim,
    subClaims: parsed.subClaims
      .filter(s => typeof s?.statement === 'string' && s.statement.trim())
      .slice(0, MAX_SUB_CLAIMS)
      .map((s, i) => ({
        id: `s${i + 1}`,
        statement: s.statement.trim(),
        kind: KINDS.includes(s.kind) ? s.kind : 'fact',
        necessary: s.necessary !== false,
        checkAgainst: Array.isArray(s.checkAgainst) ? s.checkAgainst.map(String) : [],
        killCondition: s.killCondition ?? '',
      })),
  };
  return NextResponse.json({ decomposition });
}

async function gatherEvidence(config: LLMConfig, claim: string, subClaim: SubClaim) {
  const result = await callLLMDetailed(config, buildEvidencePrompt(claim, subClaim), 8192, {
    research: { maxSearches: 6, maxFetches: 4 },
    effort: 'high',
  });

  const parsed = parseJSON<{ evidence?: unknown[]; gaps?: unknown[] }>(result.text);
  const raw = Array.isArray(parsed?.evidence) ? (parsed!.evidence as Record<string, unknown>[]) : [];

  // If the provider was meant to report what it read and reported nothing,
  // its citations cannot be checked, so treat the run as untracked.
  const tracked = result.sourcesTracked && result.sources.length > 0;

  const batch: EvidenceBatch = {
    subClaimId: subClaim.id,
    evidence: groundEvidence(subClaim.id, raw, result.sources, tracked),
    gaps: Array.isArray(parsed?.gaps) ? parsed!.gaps.map(String) : [],
    sourcesTracked: tracked,
  };
  return NextResponse.json({ batch, model: result.model });
}

async function assess(config: LLMConfig, claim: string, decomposition: Decomposition, batches: EvidenceBatch[]) {
  const scored = await callLLMDetailed(config, buildLikelihoodPrompt(decomposition, batches), 8192, { effort: 'high' });
  const answer = parseJSON<LikelihoodAnswer>(scored.text);
  if (!answer) return fail('Could not score the evidence.');

  const subClaims = assessSubClaims(decomposition, batches, answer);

  const written = await callLLMDetailed(config, buildSynthesisPrompt(claim, decomposition, subClaims), 4096, { effort: 'medium' });
  const synthesis = parseJSON<ClaimSynthesis>(written.text);

  const result: ClaimTestResult = {
    pipeline: 'claim-test',
    claim,
    decomposition,
    subClaims,
    synthesis,
    sourcesTracked: batches.length > 0 && batches.every(b => b.sourcesTracked),
    model: scored.model,
    testedAt: new Date().toISOString(),
  };
  return NextResponse.json(result);
}
