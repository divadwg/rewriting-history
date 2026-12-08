# Roadmap

Written 8 December 2026, after adding the claim test (`/challenge` → Current claim).
Items are ordered by how much they improve the trustworthiness of a result, then by effort.

## 1. Prove the claim test on real runs

The claim test compiles and its maths and citation checks pass on sample data, but it has not
yet been run end to end with a live key.

- Run the two example claims and five that already have known answers. Check that sub-claims
  are sensible, that evidence is admitted, and that a run finishes inside the 300 second limit
  per step.
- Confirm source tracking. `collectSources` in `llm-provider.ts` reads URLs out of the search
  and fetch result blocks. If a run comes back with every item "citation not verified", the
  block shape differs from what the code expects and that function needs adjusting.
- Record tokens and cost per run and show an estimate before the user starts one.

## 2. Make results durable

- Saved results are written to `.data/` on local disk (`src/lib/storage/results.ts`). On Vercel
  that disk is not persistent, so shared links are likely to break in production. Move to Blob
  or a small database.
- Long runs live in the browser tab. Move them to a background job (Vercel Workflow) so closing
  the tab does not lose a run, and stream progress back.
- Add a spend cap per run and per day. An agent loop with no ceiling is how a run turns into a
  surprise bill.

## 3. Ground the other two pipelines

- The historical pipeline still takes evidence from model memory. Give it the same
  search-and-verify step, with a toggle for questions where memory is enough.
- The article analyser scrapes DuckDuckGo HTML (`web-search.ts`), which is fragile. Replace it
  with the provider's search tool and the same citation check.
- Replace regex JSON extraction with structured outputs, so a malformed reply fails loudly
  instead of dropping fields.

## 4. Reduce the model marking its own homework

Evidence is now checked against real pages, but one model still sets the priors and the
likelihoods.

- Score likelihoods with a second provider, or several blind passes, and show the spread.
  Disagreement between scorers is itself a result.
- Backtest: run the 13 hand-built cases and a set of past contrarian claims with known outcomes,
  using only sources dated before the outcome. Publish the calibration curve on `/validation`.
- Group evidence by origin, not only by URL. Ten articles repeating one press release should
  count once.
- Add unit tests for `bayesian.ts` and `claim-engine.ts`. There are none today.

## 5. Read data directly

For financial claims the answer is usually a number in a dataset, not a sentence on a web page.

- Add connectors for the sources the French repo claim needed: OFR repo and money fund data,
  SEC N-MFP filings, BIS banking statistics, EBA transparency data, ECB collateral data.
- Let a sub-claim of kind `magnitude` name a series and a threshold, and test it against the
  series.
- Parse PDFs such as Pillar 3 reports and pull the relevant table.

## 6. Find the blind spots, not only test them

This is the product idea from the conversation with Izabella: systematise her three questions.

- A scheduled scan that proposes candidate claims in three buckets: reported but drowned out,
  important but unreported, and reported from one side only.
- A tip inbox: paste a rumour, get back the checkable parts and the data that would settle each.
- Watchlists: rerun a saved claim weekly, chart how each part's posterior moves, and alert when
  a part changes status.

## 7. Turn it into something people pay for

- Run on a server-side key behind accounts and a subscription, using the shared payments
  service, instead of asking each visitor for an API key.
- Exportable briefing: one page per claim with the parts, the evidence, the links and the data
  still missing.
- Private workspaces, so a fund's claims and watchlists are not public.

## Housekeeping

- Only the Claude model was moved to the current generation (`claude-fable-5-2`). The OpenAI,
  Gemini and Grok IDs are unchanged and can be overridden with `RH_MODEL_OPENAI`,
  `RH_MODEL_GEMINI` and `RH_MODEL_GROK`. Updating them needs a check of each provider's request
  format.
- The README is still the create-next-app default.
- `ResultClient.tsx` has two unused-variable lint warnings.
