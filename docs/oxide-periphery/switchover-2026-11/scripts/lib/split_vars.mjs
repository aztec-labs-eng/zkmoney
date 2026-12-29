// split_vars.mjs OXIDE_ROOT_VARS BRIDGES_FILE DEPLOYMENT_ID ZK_VARIABLES SLIM_VARIABLES OUT_DIR: splits Oxide's root variables into zk-root.ethpvars and slim-root.ethpvars by each root's declarations; each bridge row takes its Portal and code hash from the bridges file.
import { readFileSync, writeFileSync } from 'node:fs';
const [oxideVars, bridgesFile, deploymentId, zkVariables, slimVariables, outDir] = process.argv.slice(2);
const parse = text => Object.fromEntries(text.split('\n').filter(l => l.trim()).map(l => { const i = l.indexOf(' = '); return [l.slice(0, i), JSON.parse(l.slice(i + 3))]; }));
const declared = f => new Set([...readFileSync(f, 'utf8').matchAll(/^variable "([A-Za-z0-9_]+)"/gm)].map(m => m[1]));
const vars = parse(readFileSync(oxideVars, 'utf8'));
const dep = JSON.parse(readFileSync(bridgesFile, 'utf8')).deployments.find(d => d.deploymentId === deploymentId);
if (!dep) throw new Error('no deployment ' + deploymentId);
const listed = Object.fromEntries(dep.bridges.map(b => [b.key, b]));
const bridges = Object.fromEntries(Object.entries(vars.bridges).map(([key, value]) => {
  const b = listed[key]; if (!b) throw new Error('bridges file lacks ' + key);
  return [key, { ...value, portal: b.portal, portalCodeHash: b.portalCodeHash }];
}));
const write = (file, names, overrides) => writeFileSync(file, Object.entries({ ...vars, ...overrides }).filter(([n]) => names.has(n)).map(([n, v]) => n + ' = ' + JSON.stringify(v) + '\n').join(''), { mode: 0o600 });
const zk = declared(zkVariables), slim = declared(slimVariables);
write(outDir + '/zk-root.ethpvars', zk, { bridges });
write(outDir + '/slim-root.ethpvars', slim, {});
console.log(JSON.stringify({ oxide: Object.keys(vars), zkMissing: [...zk].filter(n => !(n in vars)), slimMissing: [...slim].filter(n => !(n in vars)), portals: Object.fromEntries(Object.entries(bridges).map(([k, b]) => [k, b.portal])) }));

