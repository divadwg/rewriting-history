'use client';

import type {
  ClaimEvidence,
  ClaimTestResult,
  SubClaimResult,
  SubClaimStatus,
} from '@/lib/engine/live/claim-engine';

export const STATUS_META: Record<SubClaimStatus, { label: string; color: string }> = {
  supported: { label: 'SUPPORTED', color: 'var(--lime-deep)' },
  contested: { label: 'CONTESTED', color: 'var(--body)' },
  refuted: { label: 'REFUTED', color: 'var(--alert-deep)' },
  untested: { label: 'UNTESTED', color: 'var(--muted)' },
};

const GROUNDING_LABEL: Record<ClaimEvidence['grounding'], string> = {
  fetched: 'page read',
  searched: 'search result only',
  unverified: 'citation not verified',
};

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

function barColor(status: SubClaimStatus): string {
  if (status === 'supported') return 'var(--lime)';
  if (status === 'refuted') return 'var(--alert)';
  return 'var(--ink)';
}

function SubClaimCard({ r, isWeakest }: { r: SubClaimResult; isWeakest: boolean }) {
  const meta = STATUS_META[r.status];
  const admitted = r.evidence.filter(e => e.admitted);
  const priorDependent =
    r.status !== 'untested' &&
    Math.max(...r.priorSweep.map(p => p.posterior)) - Math.min(...r.priorSweep.map(p => p.posterior)) > 0.4;

  return (
    <div className="card rounded-lg p-5">
      <div className="flex flex-wrap items-center gap-2 mb-2 text-xs font-mono">
        <span className="tag px-2 py-0.5 rounded" style={{ color: meta.color }}>{meta.label}</span>
        <span style={{ color: 'var(--muted)' }}>{r.subClaim.kind}</span>
        {r.subClaim.necessary && <span style={{ color: 'var(--muted)' }}>claim depends on this</span>}
        {isWeakest && <span style={{ color: 'var(--alert-deep)' }}>weakest link</span>}
      </div>

      <div className="text-base font-medium mb-3" style={{ color: 'var(--ink)' }}>{r.subClaim.statement}</div>

      {r.status === 'untested' ? (
        <p className="text-sm mb-3" style={{ color: 'var(--body)' }}>
          No admissible evidence was found, so no probability is given. This part is unknown, not disproved.
        </p>
      ) : (
        <div className="mb-3">
          <div className="flex justify-between text-xs font-mono mb-1" style={{ color: 'var(--muted)' }}>
            <span>prior {pct(r.prior)} → posterior {pct(r.posterior)}</span>
            <span>status held in {pct(r.stability)} of perturbed runs</span>
          </div>
          <div className="track w-full h-4">
            <div className="ticks h-full transition-all duration-700"
              style={{ width: `${Math.max(r.posterior * 100, 2)}%`, background: barColor(r.status) }} />
          </div>
          <div className="text-xs mt-1.5" style={{ color: 'var(--muted)' }}>
            {r.priorReason && <span>Prior: {r.priorReason} </span>}
            <span className="font-mono">
              If the prior were {r.priorSweep.map(p => `${pct(p.prior)} → ${pct(p.posterior)}`).join(', ')}.
            </span>
            {priorDependent && (
              <span style={{ color: 'var(--alert-deep)' }}> The result depends heavily on the starting prior.</span>
            )}
          </div>
        </div>
      )}

      {r.evidence.length > 0 && (
        <div className="space-y-2 mb-3">
          <div className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>
            EVIDENCE ({admitted.length} admitted of {r.evidence.length})
          </div>
          {r.evidence.map(e => (
            <div key={e.id} className="well rounded-lg p-3" style={{ opacity: e.admitted ? 1 : 0.55 }}>
              <div className="text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
                {e.fact}
                {e.dataPoint && <span className="font-mono"> [{e.dataPoint}]</span>}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono mt-1.5" style={{ color: 'var(--muted)' }}>
                <span style={{
                  color: e.direction === 'supports' ? 'var(--lime-deep)'
                    : e.direction === 'contradicts' ? 'var(--alert-deep)' : 'var(--muted)',
                }}>
                  {e.direction}
                </span>
                <span>{e.source}{e.date ? `, ${e.date}` : ''}</span>
                <span>{GROUNDING_LABEL[e.grounding]}</span>
                {e.admitted
                  ? <span>weight {pct(e.weight)} · P(E|true) {pct(e.pTrue)} · P(E|false) {pct(e.pFalse)}</span>
                  : <span style={{ color: 'var(--alert-deep)' }}>left out of the update</span>}
                {e.sourceUrl && (
                  <a href={e.sourceUrl} target="_blank" rel="noopener noreferrer"
                    className="hover:underline" style={{ color: 'var(--ink)' }}>[source]</a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4 text-xs" style={{ color: 'var(--body)' }}>
        {r.subClaim.killCondition && (
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--muted)' }}>WOULD BE REFUTED BY</div>
            {r.subClaim.killCondition}
          </div>
        )}
        {(r.gaps.length > 0 || r.subClaim.checkAgainst.length > 0) && (
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--muted)' }}>
              {r.gaps.length > 0 ? 'LOOKED FOR AND NOT FOUND' : 'WHERE TO CHECK'}
            </div>
            <ul className="space-y-1">
              {(r.gaps.length > 0 ? r.gaps : r.subClaim.checkAgainst).map((g, i) => (
                <li key={i} className="pl-3" style={{ borderLeft: '2px solid var(--line)' }}>{g}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ClaimResultView({ result }: { result: ClaimTestResult }) {
  const counts = result.subClaims.reduce<Record<SubClaimStatus, number>>(
    (acc, r) => ({ ...acc, [r.status]: acc[r.status] + 1 }),
    { supported: 0, contested: 0, refuted: 0, untested: 0 },
  );
  const s = result.synthesis;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3 text-xs font-mono" style={{ color: 'var(--muted)' }}>
        <span className="tag px-2 py-1 rounded" style={{ color: 'var(--ink)' }}>Claim test</span>
        {(Object.keys(counts) as SubClaimStatus[]).filter(k => counts[k] > 0).map(k => (
          <span key={k} style={{ color: STATUS_META[k].color }}>{counts[k]} {k}</span>
        ))}
        <span>{result.model}</span>
        <span>{result.testedAt.slice(0, 10)}</span>
      </div>

      {!result.sourcesTracked && (
        <div className="well text-xs rounded-lg p-3" style={{ color: 'var(--alert-deep)' }}>
          This provider does not report which pages it read, so citations could not be checked.
          Evidence was admitted at reduced weight. Run with Claude for verified sources.
        </div>
      )}

      <div className="card rounded-lg p-6">
        <div className="text-xs font-mono mb-2" style={{ color: 'var(--muted)' }}>CLAIM</div>
        {s?.headline && (
          <h2 className="text-xl font-semibold mb-4" style={{ color: 'var(--ink)' }}>{s.headline}</h2>
        )}
        <div className="grid md:grid-cols-2 gap-6">
          <div>
            <div className="text-xs font-semibold mb-1" style={{ color: 'var(--muted)' }}>Conventional view</div>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--body)' }}>
              {result.decomposition.conventionalView}
            </p>
          </div>
          <div>
            <div className="text-xs font-semibold mb-1" style={{ color: 'var(--ink)' }}>Contrarian claim</div>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--body)' }}>
              {result.decomposition.contrarianClaim}
            </p>
          </div>
        </div>
      </div>

      {s?.overallRead && (
        <div className="well rounded-lg p-5">
          <div className="text-xs font-semibold mb-1" style={{ color: 'var(--ink)' }}>WHAT THE EVIDENCE SHOWS</div>
          <p className="text-base leading-relaxed" style={{ color: 'var(--ink)' }}>{s.overallRead}</p>
        </div>
      )}

      {s?.whatIsNew && (
        <div className="well rounded-lg p-5">
          <div className="text-xs font-semibold mb-1" style={{ color: 'var(--lime-deep)' }}>WHAT THE CONVENTIONAL VIEW MISSES</div>
          <p className="text-base leading-relaxed" style={{ color: 'var(--ink)' }}>{s.whatIsNew}</p>
        </div>
      )}

      <div>
        <h3 className="text-lg font-semibold mb-1" style={{ color: 'var(--ink)' }}>The claim, part by part</h3>
        <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
          Each part is tested on its own. Evidence enters the update only if its link is a page the model
          saw during the run. Repeat items from one page count for less.
        </p>
        <div className="space-y-4">
          {result.subClaims.map(r => (
            <SubClaimCard key={r.subClaim.id} r={r} isWeakest={s?.weakestLink === r.subClaim.id} />
          ))}
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        {s?.nextData && s.nextData.length > 0 && (
          <div className="well rounded-lg p-4">
            <div className="text-xs font-semibold mb-2" style={{ color: 'var(--muted)' }}>DATA TO PULL NEXT</div>
            <ul className="space-y-1.5">
              {s.nextData.map((d, i) => (
                <li key={i} className="text-xs pl-3 leading-relaxed"
                  style={{ color: 'var(--body)', borderLeft: '2px solid var(--line)' }}>{d}</li>
              ))}
            </ul>
          </div>
        )}
        {s?.confidenceNote && (
          <div className="well rounded-lg p-4">
            <div className="text-xs font-semibold mb-1" style={{ color: 'var(--muted)' }}>HOW FAR TO TRUST THIS</div>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--body)' }}>{s.confidenceNote}</p>
          </div>
        )}
      </div>
    </div>
  );
}
