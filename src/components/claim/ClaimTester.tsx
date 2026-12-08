'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useApiKey } from '@/components/ApiKeyProvider';
import {
  ClaimTestResult,
  Decomposition,
  EvidenceBatch,
  SUGGESTED_CLAIMS,
} from '@/lib/engine/live/claim-engine';
import ClaimResultView from './ClaimResultView';

type PartState = 'waiting' | 'searching' | 'done' | 'failed';
type Phase = 'idle' | 'decomposing' | 'gathering' | 'assessing';

const MIN_CLAIM_LENGTH = 20;

async function postStep<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/live/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: `Request failed (${res.status})` }));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data as T;
}

export default function ClaimTester() {
  const { provider, apiKey, isConfigured, setShowSettings } = useApiKey();
  const [claim, setClaim] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [decomposition, setDecomposition] = useState<Decomposition | null>(null);
  const [parts, setParts] = useState<Record<string, { state: PartState; found: number }>>({});
  const [result, setResult] = useState<ClaimTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const busy = phase !== 'idle';

  const run = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < MIN_CLAIM_LENGTH) {
      setError('Describe the claim in a sentence or two.');
      return;
    }
    if (!isConfigured) {
      setError('Set an API key first.');
      setShowSettings(true);
      return;
    }

    setClaim(trimmed);
    setError(null);
    setResult(null);
    setShareUrl(null);
    setDecomposition(null);
    setParts({});
    const auth = { claim: trimmed, provider, apiKey };

    try {
      setPhase('decomposing');
      const { decomposition: d } = await postStep<{ decomposition: Decomposition }>({ step: 'decompose', ...auth });
      setDecomposition(d);
      setParts(Object.fromEntries(d.subClaims.map(s => [s.id, { state: 'searching' as PartState, found: 0 }])));

      // One search pass per part, run side by side. A part that fails is
      // carried forward with no evidence so the rest of the test still runs.
      setPhase('gathering');
      const batches = await Promise.all(d.subClaims.map(async sub => {
        try {
          const { batch } = await postStep<{ batch: EvidenceBatch }>({ step: 'evidence', subClaim: sub, ...auth });
          setParts(p => ({ ...p, [sub.id]: { state: 'done', found: batch.evidence.filter(e => e.admitted).length } }));
          return batch;
        } catch {
          setParts(p => ({ ...p, [sub.id]: { state: 'failed', found: 0 } }));
          return { subClaimId: sub.id, evidence: [], gaps: ['The search for this part failed.'], sourcesTracked: false };
        }
      }));

      setPhase('assessing');
      setResult(await postStep<ClaimTestResult>({ step: 'assess', decomposition: d, batches, ...auth }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Claim test failed');
    } finally {
      setPhase('idle');
    }
  }, [isConfigured, provider, apiKey, setShowSettings]);

  const saveAndShare = useCallback(async () => {
    if (!result) return;
    setSaving(true);
    try {
      const res = await fetch('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'challenge', title: result.synthesis?.headline || result.claim.slice(0, 120), data: result }),
      });
      const data = await res.json();
      if (!data.url) throw new Error(data.error || 'Could not save');
      const full = `${window.location.origin}${data.url}`;
      setShareUrl(full);
      navigator.clipboard?.writeText(full).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }, [result]);

  const reset = () => {
    setResult(null);
    setDecomposition(null);
    setParts({});
    setClaim('');
    setError(null);
    setShareUrl(null);
  };

  return (
    <div>
      <p className="text-sm mb-2" style={{ color: 'var(--body)' }}>
        State a present-day claim as conventional view versus contrarian view. The system splits it into
        parts that can each be checked, searches live sources for each part, and updates a prior
        only on evidence whose source it actually read.
      </p>
      <div className="text-xs mb-8 font-mono flex flex-wrap gap-4" style={{ color: 'var(--muted)' }}>
        <span>1. Split into parts</span>
        <span style={{ color: 'var(--faint)' }}>→</span>
        <span>2. Search live sources</span>
        <span style={{ color: 'var(--faint)' }}>→</span>
        <span>3. Check citations</span>
        <span style={{ color: 'var(--faint)' }}>→</span>
        <span>4. Update priors</span>
      </div>

      {!result && (
        <div className="flex flex-col gap-3 mb-8">
          <textarea
            value={claim}
            onChange={e => setClaim(e.target.value)}
            rows={4}
            placeholder="The conventional view is that… The contrarian view is that…"
            aria-label="Claim to test"
            className="field rounded-lg px-4 py-3 text-sm"
            style={{ color: 'var(--ink)' }}
            disabled={busy}
          />
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <button
              onClick={() => run(claim)}
              disabled={busy || claim.trim().length < MIN_CLAIM_LENGTH}
              className="btn-primary px-6 py-3 rounded-lg font-semibold text-sm transition-opacity"
              style={{ color: 'var(--on-key)', opacity: busy || claim.trim().length < MIN_CLAIM_LENGTH ? 0.5 : 1 }}
            >
              Test claim
            </button>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              Takes a few minutes and makes several search-enabled model calls on your key.
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="well text-xs rounded-lg p-3 mb-6" style={{ color: 'var(--alert-deep)' }}>{error}</div>
      )}

      {busy && (
        <div className="card rounded-lg p-5 mb-8" aria-live="polite">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-5 h-5 rounded-full border-2 animate-spin flex-shrink-0"
              style={{ borderColor: 'var(--line)', borderTopColor: 'var(--ink)' }} />
            <div className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              {phase === 'decomposing' && 'Splitting the claim into checkable parts…'}
              {phase === 'gathering' && 'Searching live sources for each part…'}
              {phase === 'assessing' && 'Scoring the evidence and updating priors…'}
            </div>
          </div>
          {decomposition && (
            <ul className="space-y-2">
              {decomposition.subClaims.map(s => {
                const p = parts[s.id];
                return (
                  <li key={s.id} className="flex items-start justify-between gap-4 text-sm">
                    <span style={{ color: 'var(--body)' }}>{s.statement}</span>
                    <span className="text-xs font-mono flex-shrink-0" style={{
                      color: p?.state === 'failed' ? 'var(--alert-deep)' : p?.state === 'done' ? 'var(--lime-deep)' : 'var(--muted)',
                    }}>
                      {p?.state === 'done' ? `${p.found} admitted` : p?.state === 'failed' ? 'search failed' : 'searching…'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {!result && !busy && (
        <>
          <Link href="/results/french-banks-treasury-repo" className="callout mb-8 hover:opacity-90">
            <span className="text-xs flex-1 min-w-0" style={{ color: 'var(--body)' }}>
              <strong style={{ color: 'var(--ink)' }}>See a finished test:</strong> do French banks carry a hidden
              $1 trillion Treasury repo exposure? One part supported, one contested, three refuted.
            </span>
            <span className="btn text-xs px-4 py-2 flex-shrink-0">View result</span>
          </Link>
          <h2 className="text-lg font-semibold mb-4" style={{ color: 'var(--ink)' }}>Or try one of these:</h2>
          <div className="grid md:grid-cols-2 gap-3">
            {SUGGESTED_CLAIMS.map((s, i) => (
              <button key={i} onClick={() => run(s.claim)}
                className="card text-left rounded-lg p-4 transition-all hover:scale-[1.01]">
                <div className="text-sm font-medium mb-2" style={{ color: 'var(--ink)' }}>{s.claim}</div>
                <div className="text-xs italic" style={{ color: 'var(--muted)' }}>Checks against: {s.hint}</div>
              </button>
            ))}
          </div>
        </>
      )}

      {result && (
        <>
          <ClaimResultView result={result} />
          {shareUrl && (
            <div className="well rounded-lg p-3 mt-8 text-xs font-mono truncate" style={{ color: 'var(--muted)' }}>
              Link copied: {shareUrl}
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-3 justify-center pt-8">
            <button onClick={saveAndShare} disabled={saving || !!shareUrl}
              className="btn-primary text-sm px-6 py-2.5 rounded-lg font-semibold"
              style={{ color: 'var(--on-key)', opacity: saving ? 0.5 : 1 }}>
              {saving ? 'Saving…' : shareUrl ? 'Saved' : 'Save & Share'}
            </button>
            <button onClick={reset} className="btn text-sm px-6 py-2.5 rounded-lg font-medium" style={{ color: 'var(--body)' }}>
              New claim
            </button>
          </div>
        </>
      )}
    </div>
  );
}
