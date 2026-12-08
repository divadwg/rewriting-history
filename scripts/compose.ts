/**
 * Print what the mechanism library composes into. Run with `npm run compose`.
 * The scan uses this to see which chains are new after adding blocks.
 */
import lib from '../src/lib/data/mechanisms.json';
import candidates from '../src/lib/data/candidates.json';
import { candidateChains, checkChain, composeAll, describeChain, type Library, type Link } from '../src/lib/engine/mechanisms';

const library = lib as unknown as Library;
const report = composeAll(library);
const used = new Set((candidates.candidates as { chain: string[] }[]).map(c => c.chain.join('>')));

console.log(`${library.links.length} blocks, ${report.connected} connected chains, ${report.chains.length} pass`);
console.log('rejected:', JSON.stringify(report.rejected));
console.log('\nChains joining ends not already linked (* = already written up as a candidate):');
for (const c of candidateChains(library, report)) {
  const ids = c.links.map(l => l.id).join('>');
  const d = describeChain(library, c);
  console.log(`${used.has(ids) ? '*' : ' '} ${c.kind.padEnd(10)} ${c.sign} ${(c.confidence?.toFixed(2) ?? ' n/a')} ${ids.padEnd(16)} ${d.from.label}  =>  ${d.to.label}`);
}

// Self-test: break every passing chain three ways and count how many the checker rejects.
let caught = 0;
let total = 0;
for (const c of report.chains) {
  const last = c.links.length - 1;
  const broken: Link[][] = [
    c.links.map((l, i) => (i === 0 ? { ...l, status: 'refuted' as const } : l)),
    c.links.map((l, i) => (i === 0 ? { ...l, domain: { ...l.domain, jurisdictions: ['JP'] } } : l)),
    c.links.map((l, i) => (i === last ? { ...l, domain: { ...l.domain, to: '2001-01' } } : l)),
  ];
  for (const b of broken) {
    total++;
    if (typeof checkChain(library, b) === 'string') caught++;
  }
}
console.log(`\nself-test: checker rejected ${caught} of ${total} deliberately broken chains`);
