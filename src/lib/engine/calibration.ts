/**
 * Forward scoring of predictions.
 *
 * Testing the system on past claims does not work: the model already knows how
 * they turned out, so a good score would prove nothing. Instead every claim
 * test and every composed candidate registers a dated prediction that can
 * fail, and the score builds up as those dates pass.
 */

export interface Prediction {
  id: string;
  /** Id of the claim test or candidate it belongs to. */
  claim: string;
  madeOn: string;
  statement: string;
  /** Probability given to the statement being true. */
  probability: number;
  resolvesBy: string;
  resolutionSource: string;
  /** null until resolved. */
  outcome: boolean | null;
  resolvedOn: string | null;
  note: string | null;
}

export interface CalibrationBucket {
  /** Lower edge of the stated-probability band, e.g. 0.6 for 60-80%. */
  from: number;
  to: number;
  count: number;
  /** Share of predictions in the band that came true. */
  observed: number | null;
}

export interface Scorecard {
  open: number;
  resolved: number;
  /** Mean squared error of the probabilities: 0 is perfect, 0.25 is a coin flip. */
  brier: number | null;
  /** Brier score of always answering 50%, for comparison. */
  baseline: number;
  buckets: CalibrationBucket[];
  overdue: Prediction[];
}

const BANDS = [0, 0.2, 0.4, 0.6, 0.8];

export function scorePredictions(predictions: Prediction[], today = new Date().toISOString().slice(0, 10)): Scorecard {
  const resolved = predictions.filter(p => p.outcome !== null);
  const open = predictions.filter(p => p.outcome === null);

  const brier = resolved.length
    ? resolved.reduce((s, p) => s + (p.probability - (p.outcome ? 1 : 0)) ** 2, 0) / resolved.length
    : null;

  const buckets = BANDS.map(from => {
    const to = from + 0.2;
    const inBand = resolved.filter(p => p.probability >= from && (p.probability < to || (to >= 1 && p.probability <= 1)));
    return {
      from,
      to,
      count: inBand.length,
      observed: inBand.length ? inBand.filter(p => p.outcome).length / inBand.length : null,
    };
  });

  return {
    open: open.length,
    resolved: resolved.length,
    brier,
    baseline: 0.25,
    buckets,
    overdue: open.filter(p => p.resolvesBy < today),
  };
}
