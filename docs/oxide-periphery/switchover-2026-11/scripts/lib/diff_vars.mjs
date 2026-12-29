// diff_vars.mjs PASSED GENERATED: the differing values of two .ethpvars files, by path, and whether their bytes are equal.
import { readFileSync } from 'node:fs';
const [a, b] = process.argv.slice(2);
const parse = f => Object.fromEntries(readFileSync(f, 'utf8').split('\n').filter(l => l.trim()).map(l => { const i = l.indexOf(' = '); return [l.slice(0, i), JSON.parse(l.slice(i + 3))]; }));
const A = parse(a), B = parse(b);
const out = [];
const walk = (x, y, p) => {
  if (JSON.stringify(x) === JSON.stringify(y)) return;
  if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], p + '.' + k);
    return;
  }
  out.push({ path: p, passed: x === undefined ? '(absent)' : x, generated: y === undefined ? '(absent)' : y });
};
for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) walk(A[k], B[k], k);
const order = f => Object.keys(parse(f));
console.log(JSON.stringify({ differences: out, keyOrderEqual: JSON.stringify(order(a)) === JSON.stringify(order(b)), bytesEqual: readFileSync(a).equals(readFileSync(b)) }, null, 1));

