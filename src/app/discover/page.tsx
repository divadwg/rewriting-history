import Link from 'next/link';
import libraryJson from '@/lib/data/mechanisms.json';
import candidatesJson from '@/lib/data/candidates.json';
import predictionsJson from '@/lib/data/predictions.json';
import {
  candidateChains,
  composeAll,
  type Library,
  type Link as Mechanism,
  type LinkStatus,
} from '@/lib/engine/mechanisms';
import { scorePredictions, type Prediction } from '@/lib/engine/calibration';

export const metadata = { title: 'Discover' };

interface Candidate {
  id: string;
  foundOn: string;
  chain: string[];
  requires: string[];
  headline: string;
  conventional: string;
  claim: string;
  bucket: 'drowned-out' | 'unreported' | 'one-sided';
  novelty: string;
  whyUncertain: string;
  prediction: string;
}

const BUCKET_LABEL: Record<Candidate['bucket'], string> = {
  'drowned-out': 'Reported but drowned out',
  unreported: 'Important but unreported',
  'one-sided': 'Told from one side',
};

const STATUS_COLOR: Record<LinkStatus, string> = {
  supported: 'var(--lime-deep)',
  contested: 'var(--body)',
  refuted: 'var(--alert-deep)',
  proposed: 'var(--muted)',
};

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

function Block({ link, lib }: { link: Mechanism; lib: Library }) {
  const term = (id: string) => lib.terms.find(t => t.id === id)?.label ?? id;
  return (
    <div className="well rounded-lg p-3 flex-1 min-w-0" style={{ minWidth: 200 }}>
      <div className="flex items-center gap-2 text-xs font-mono mb-1.5">
        <span style={{ color: STATUS_COLOR[link.status] }}>{link.status.toUpperCase()}</span>
        {link.confidence !== null && <span style={{ color: 'var(--muted)' }}>{pct(link.confidence)}</span>}
        <span style={{ color: 'var(--faint)' }}>{link.id}</span>
      </div>
      <div className="text-xs mb-1" style={{ color: 'var(--muted)' }}>{term(link.from)}</div>
      <div className="text-xs font-mono mb-1" style={{ color: 'var(--faint)' }}>{link.sign === '-' ? '⊣ reduces' : '→ leads to'}</div>
      <div className="text-sm font-medium" style={{ color: 'var(--ink)' }}>{term(link.to)}</div>
      {link.sources.length > 0 && (
        <div className="flex flex-wrap gap-x-2 text-xs font-mono mt-2">
          {link.sources.map((s, i) => (
            <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}
              className="hover:underline" style={{ color: 'var(--body)' }}>
              [{s.grounding === 'fetched' ? 'read' : 'search'} {i + 1}]
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function DiscoverPage() {
  const lib = libraryJson as unknown as Library;
  const candidates = (candidatesJson.candidates as unknown as Candidate[])
    .slice()
    .sort((a, b) => b.foundOn.localeCompare(a.foundOn));
  const predictions = predictionsJson.predictions as unknown as Prediction[];

  const report = composeAll(lib);
  const novel = candidateChains(lib, report);
  const rejected = Object.values(report.rejected).reduce((a, b) => a + b, 0);
  const score = scorePredictions(predictions);
  const link = (id: string) => lib.links.find(l => l.id === id);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <h1 className="text-3xl font-semibold mb-3" style={{ color: 'var(--ink)' }}>Discover</h1>
      <p className="text-sm leading-relaxed max-w-3xl mb-2" style={{ color: 'var(--body)' }}>
        Every claim the system tests leaves behind building blocks: single cause-and-effect findings, each with its
        sources and the place, period and actors it applies to. This page snaps those blocks together into chains
        nobody asked about, and turns the most interesting ones into new claims.
      </p>
      <p className="text-sm leading-relaxed max-w-3xl mb-8" style={{ color: 'var(--body)' }}>
        A chain that fits together is not thereby true. So each new claim carries a dated prediction that can
        fail, and the scorecard at the bottom records how those predictions turn out.
      </p>

      {/* Funnel */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-10">
        {[
          { n: lib.links.length, label: 'building blocks' },
          { n: report.connected, label: 'chains that connect' },
          { n: report.chains.length, label: `pass the checks (${rejected} rejected)` },
          { n: novel.length, label: 'join ends not already linked' },
        ].map(s => (
          <div key={s.label} className="card rounded-lg p-4">
            <div className="text-2xl font-mono font-semibold" style={{ color: 'var(--ink)' }}>{s.n}</div>
            <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* Candidates */}
      <h2 className="text-lg font-semibold mb-1" style={{ color: 'var(--ink)' }}>New claims from composition</h2>
      <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
        Updated {candidatesJson.updatedAt}. Grey blocks are proposed joins that have not been tested yet.
      </p>
      <div className="space-y-6 mb-12">
        {candidates.map(c => {
          const p = predictions.find(x => x.id === c.prediction);
          const blocks = c.chain.map(link).filter((l): l is Mechanism => !!l);
          const needs = c.requires.map(link).filter((l): l is Mechanism => !!l);
          return (
            <div key={c.id} className="card rounded-lg p-5">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono mb-2">
                <span className="tag px-2 py-0.5 rounded" style={{ color: 'var(--ink)' }}>{BUCKET_LABEL[c.bucket]}</span>
                <span style={{ color: 'var(--muted)' }}>found {c.foundOn}</span>
                <span style={{ color: 'var(--muted)' }}>untested candidate</span>
              </div>
              <h3 className="text-lg font-semibold mb-3" style={{ color: 'var(--ink)' }}>{c.headline}</h3>
              <div className="grid md:grid-cols-2 gap-5 mb-4">
                <div>
                  <div className="text-xs font-semibold mb-1" style={{ color: 'var(--muted)' }}>Conventional view</div>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--body)' }}>{c.conventional}</p>
                </div>
                <div>
                  <div className="text-xs font-semibold mb-1" style={{ color: 'var(--ink)' }}>What the blocks imply</div>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--body)' }}>{c.claim}</p>
                </div>
              </div>

              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--muted)' }}>THE CHAIN</div>
              <div className="flex flex-col md:flex-row gap-2 mb-2">
                {blocks.map(l => <Block key={l.id} link={l} lib={lib} />)}
              </div>
              {needs.length > 0 && (
                <>
                  <div className="text-xs font-semibold mt-3 mb-2" style={{ color: 'var(--muted)' }}>WHICH ALSO NEEDS</div>
                  <div className="flex flex-col md:flex-row gap-2 mb-2">
                    {needs.map(l => <Block key={l.id} link={l} lib={lib} />)}
                  </div>
                </>
              )}

              <div className="grid md:grid-cols-2 gap-5 mt-4 text-xs" style={{ color: 'var(--body)' }}>
                <div>
                  <div className="font-semibold mb-1" style={{ color: 'var(--muted)' }}>HAS ANYONE SAID THIS?</div>
                  {c.novelty}
                </div>
                <div>
                  <div className="font-semibold mb-1" style={{ color: 'var(--muted)' }}>WHY IT MIGHT BE WRONG</div>
                  {c.whyUncertain}
                </div>
              </div>

              {p && (
                <div className="well rounded-lg p-3 mt-4">
                  <div className="text-xs font-semibold mb-1" style={{ color: 'var(--muted)' }}>
                    PREDICTION · {pct(p.probability)} · resolves by {p.resolvesBy}
                  </div>
                  <div className="text-sm" style={{ color: 'var(--ink)' }}>{p.statement}</div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Scorecard */}
      <h2 className="text-lg font-semibold mb-1" style={{ color: 'var(--ink)' }}>Scorecard</h2>
      <p className="text-xs mb-4 max-w-3xl" style={{ color: 'var(--muted)' }}>
        Scoring the system on past claims would prove nothing, because the model already knows how they ended.
        Predictions are registered before the outcome instead and scored as they fall due.
      </p>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="card rounded-lg p-4">
          <div className="text-2xl font-mono font-semibold" style={{ color: 'var(--ink)' }}>{score.open}</div>
          <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>open predictions</div>
        </div>
        <div className="card rounded-lg p-4">
          <div className="text-2xl font-mono font-semibold" style={{ color: 'var(--ink)' }}>{score.resolved}</div>
          <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>resolved</div>
        </div>
        <div className="card rounded-lg p-4">
          <div className="text-2xl font-mono font-semibold" style={{ color: 'var(--ink)' }}>
            {score.brier === null ? '–' : score.brier.toFixed(3)}
          </div>
          <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
            Brier score (0 is perfect, {score.baseline} is a coin flip)
          </div>
        </div>
        <div className="card rounded-lg p-4">
          <div className="text-2xl font-mono font-semibold"
            style={{ color: score.overdue.length ? 'var(--alert-deep)' : 'var(--ink)' }}>
            {score.overdue.length}
          </div>
          <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>past due, awaiting resolution</div>
        </div>
      </div>
      {score.resolved === 0 && (
        <div className="well text-xs rounded-lg p-3 mb-4" style={{ color: 'var(--body)' }}>
          Nothing has resolved yet, so there is no score. The first prediction falls due on{' '}
          {predictions.map(p => p.resolvesBy).sort()[0]}.
        </div>
      )}
      <div className="space-y-2 mb-12">
        {predictions.slice().sort((a, b) => a.resolvesBy.localeCompare(b.resolvesBy)).map(p => (
          <div key={p.id} className="card rounded-lg p-4 flex flex-col sm:flex-row sm:items-start gap-3">
            <div className="text-lg font-mono font-semibold flex-shrink-0 w-14" style={{ color: 'var(--ink)' }}>
              {pct(p.probability)}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm" style={{ color: 'var(--ink)' }}>{p.statement}</div>
              <div className="flex flex-wrap gap-x-3 text-xs font-mono mt-1.5" style={{ color: 'var(--muted)' }}>
                <span>made {p.madeOn}</span>
                <span>resolves by {p.resolvesBy}</span>
                <span style={{
                  color: p.outcome === null ? 'var(--muted)' : p.outcome ? 'var(--lime-deep)' : 'var(--alert-deep)',
                }}>
                  {p.outcome === null ? 'open' : p.outcome ? 'came true' : 'did not come true'}
                </span>
                {p.claim === 'french-banks-treasury-repo' && (
                  <Link href="/results/french-banks-treasury-repo" className="hover:underline" style={{ color: 'var(--ink)' }}>
                    [claim test]
                  </Link>
                )}
              </div>
              <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Checked against: {p.resolutionSource}</div>
              {p.note && <div className="text-xs mt-1 italic" style={{ color: 'var(--muted)' }}>{p.note}</div>}
            </div>
          </div>
        ))}
      </div>

      {/* Library */}
      <h2 className="text-lg font-semibold mb-1" style={{ color: 'var(--ink)' }}>The building blocks</h2>
      <p className="text-xs mb-4 max-w-3xl" style={{ color: 'var(--muted)' }}>
        Two blocks join only if one ends where the next begins, their places, periods and actors overlap, and
        neither has been refuted. That check is mechanical. It catches chains that cannot hold, not chains that
        happen to be false.
      </p>
      <div className="grid md:grid-cols-2 gap-2">
        {lib.links.map(l => (
          <div key={l.id} className="card rounded-lg p-3">
            <div className="flex items-center gap-2 text-xs font-mono mb-1">
              <span style={{ color: 'var(--faint)' }}>{l.id}</span>
              <span style={{ color: STATUS_COLOR[l.status] }}>{l.status.toUpperCase()}</span>
              {l.confidence !== null && <span style={{ color: 'var(--muted)' }}>{pct(l.confidence)}</span>}
              <span style={{ color: 'var(--muted)' }}>{l.domain.jurisdictions.join(', ')}</span>
            </div>
            <div className="text-sm" style={{ color: 'var(--body)' }}>{l.statement}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
