// leafdiff.js OXIDE_FILE ZK_FILE: the differing leaves of two JSON files, as a JSON array of {path, deployment, oxide,
// zk}. Arrays whose items all carry an id are matched by id; deployment is the deploymentId of the nearest entry that
// holds the leaf, so a caller can check that every difference stays inside one deployment.
const fs = require('fs');
const [a, b] = process.argv.slice(2).map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
const isObject = value => value !== null && typeof value === 'object';
const idOf = value => (isObject(value) ? (value.deploymentId ?? value.id ?? value.bridgeId) : undefined);
const deploymentOf = value => (isObject(value) && !Array.isArray(value) ? value.deploymentId : undefined);
const show = value => (value === undefined ? '(absent)' : JSON.stringify(value).slice(0, 140));
const out = [];
function walk(x, y, path, deployment) {
  if (JSON.stringify(x) === JSON.stringify(y)) return;
  const here = deploymentOf(x) ?? deploymentOf(y) ?? deployment;
  if (isObject(x) && isObject(y) && Array.isArray(x) === Array.isArray(y)) {
    if (Array.isArray(x) && [...x, ...y].every(item => idOf(item) !== undefined)) {
      const ids = [...new Set([...x, ...y].map(idOf))];
      for (const id of ids) walk(x.find(item => idOf(item) === id), y.find(item => idOf(item) === id), `${path}[${id}]`, here);
      return;
    }
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[key], y[key], `${path}/${key}`, here);
    return;
  }
  out.push({ path: path || '/', deployment: here ?? null, oxide: show(x), zk: show(y) });
}
walk(a, b, '', undefined);
console.log(JSON.stringify(out, null, 1));
