// verify_import.mjs CONVERTED_JSON READBACK_DIR: checks a full download of the records bucket against the converted
// records: every object byte-equal with its SHA-256, every pointer's current.json naming its object, and no other file.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
const [convertedFile, dir] = process.argv.slice(2);
const converted = JSON.parse(readFileSync(convertedFile, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const found = new Set(walk(dir).map(f => path.relative(dir, f)));
const problems = [];
const expected = new Set();
for (const [key, value] of Object.entries(converted.objects)) {
  expected.add(key);
  const want = Buffer.from(value.base64, 'base64');
  if (sha(want) !== value.sha256) problems.push({ key, problem: 'converted base64 does not hash to its sha256' });
  if (!found.has(key)) { problems.push({ key, problem: 'missing in bucket' }); continue; }
  const got = readFileSync(path.join(dir, key));
  if (!got.equals(want)) problems.push({ key, problem: 'bytes differ', got: sha(got), want: value.sha256 });
}
for (const [unit, value] of Object.entries(converted.pointers)) {
  const key = converted.catalogPrefix + unit + '/current.json';
  expected.add(key);
  if (!found.has(key)) { problems.push({ key, problem: 'missing pointer' }); continue; }
  const got = JSON.parse(readFileSync(path.join(dir, key), 'utf8'));
  if (JSON.stringify(got) !== JSON.stringify(value)) problems.push({ key, problem: 'pointer differs', got, want: value });
  if (converted.objects[value.path]?.sha256 !== value.sha256) problems.push({ key, problem: 'pointer names no converted object with its sha256' });
}
const extra = [...found].filter(key => !expected.has(key));
console.log(JSON.stringify({ objects: Object.keys(converted.objects).length, pointers: Object.keys(converted.pointers).length,
  bucketFiles: found.size, extra, problems }, null, 1));
process.exit(problems.length || extra.length ? 1 : 0);
