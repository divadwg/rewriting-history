# Weekly scan

Instructions for whoever (person or agent) runs the periodic scan. The aim is
to add tested building blocks, compose them into new candidate claims, and
resolve predictions that have fallen due. All output is data files; no code
changes.

## Files

- `src/lib/data/mechanisms.json`: terms and links (the building blocks)
- `src/lib/data/candidates.json`: claims composed from links
- `src/lib/data/predictions.json`: dated predictions and their outcomes
- `src/lib/data/claims/*.json`: full claim tests, shown at `/results/<id>`

`/discover` renders the first three. Type definitions are in
`src/lib/engine/mechanisms.ts` and `src/lib/engine/calibration.ts`.

## Steps

1. **Resolve predictions.** For each prediction in `predictions.json` with
   `outcome: null` and `resolvesBy` on or before today, search for the named
   resolution source. If it settles the question, set `outcome`, `resolvedOn`
   and a one-line `note` citing the source. If it cannot be settled yet, leave
   it open. Never change `probability` or `statement` after the fact.

2. **Look for new material.** Search for developments in the areas the library
   already covers, and for one new area, using three questions:
   - What has been reported but drowned out by louder news?
   - What looks important and has not been reported?
   - What has been told from one side only?

3. **Add blocks.** For each finding worth keeping, add a link with status
   `supported`, `contested` or `refuted`. Rules:
   - Every source URL must be a page opened or returned by a search in this
     run. Mark it `fetched` or `searched` accordingly. No URLs from memory.
   - Set the domain honestly: jurisdictions, actors, and a `from` date when
     the finding only holds after some date.
   - Reuse an existing term where one fits; a link that shares no term with
     the library cannot compose with anything.
   - A join you are inferring, with no source that tests it, is `proposed`
     with `confidence: null`.

4. **Compose.** Run `npm run compose`. Look at chains not marked `*`.

5. **Write up at most three candidates.** For each, do one search to see
   whether anyone has already made the claim and record the answer plainly in
   `novelty`, including when the answer is "this is well known". State why it
   might be wrong. Register one prediction: a statement a named public source
   will settle by a stated date, with a probability. Avoid predictions that
   cannot fail.

6. **Check and hand over.** Run `npm run build`. Update `updatedAt` in each
   file changed. Do not write about private individuals, and do not state as
   fact anything about a named firm that the sources do not state.
