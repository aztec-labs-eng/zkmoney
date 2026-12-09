// check_params.mjs: resolves every deployment input the deploy workflow reads, through the deployer's own loader, and the
// facts its stages read; prints each one's source and whether it resolves, never a value. check_params.sh runs it with
// the zk.money profile and DEP, OXIDE_ENV, OPERATOR_ID, ROLLUP_VERSION, ZK_FACTS and ZK_MANIFEST_BUCKET_FACT set.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const required = ['DEP', 'OXIDE_ENV', 'OPERATOR_ID', 'ROLLUP_VERSION', 'ZK_FACTS', 'ZK_MANIFEST_BUCKET_FACT'];
for (const name of required) if (!process.env[name]) throw new Error(`${name} is not set`);
const { DEP, OXIDE_ENV: env, OPERATOR_ID: operator, ROLLUP_VERSION: rollup } = process.env;
const helpers = await import(pathToFileURL(path.join(DEP, 'dist/lib/aws_param_helpers.js')).href);
const { resolve, parameterPath, secretName, entryFor, inParameterStore } = helpers;

const rows = [];
const check = (job, name, unit, l2) => {
  const entry = entryFor(name);
  let where;
  try {
    where = inParameterStore(entry.ref ? entryFor(entry.ref) : entry)
      ? parameterPath(env, unit, name, l2)
      : 'secretsmanager:' + secretName(env, unit, name);
  } catch (error) {
    where = String(error.message);
  }
  try {
    rows.push({ job, name, source: resolve(env, unit, [name], l2).get(name).path, ok: true });
  } catch (error) {
    rows.push({ job, name, source: where, ok: false, error: String(error.message).split('\n')[0].slice(0, 160) });
  }
};
const root = ['RELEASE_BUCKET', 'PORTAL_OWNER', 'L1_DEPLOYERS', 'DEPLOYMENT_MAX_SPEND_WEI', 'L1_RPC_URL',
  'L1_VERIFICATION_RPC_URL', 'AZTEC_NODE_API_KEY', 'L2_DEPLOYER_SECRET', 'L1_DEPLOYER_PRIVATE_KEY',
  'PORTAL_OWNER_KEYSTORE_JSON', 'PORTAL_OWNER_KEYSTORE_PASSWORD', 'NAME_OWNER_KEYSTORE_JSON',
  'NAME_OWNER_KEYSTORE_PASSWORD', 'NAME_OWNER', 'DOMAIN_OWNER', 'RESOLVER_OPERATOR'];
for (const name of root) check('root', name);
check('root', 'L2_AZTEC_NODE_URL', undefined, rollup);
for (const name of ['RELEASE_BUCKET', 'L1_RPC_URL', 'AZTEC_NODE_API_KEY']) check('resolver_foundation', name);
for (const name of ['RELEASE_BUCKET', 'L1_RPC_URL', 'L1_VERIFICATION_RPC_URL', 'AZTEC_NODE_API_KEY', 'RESOLVER_OPERATOR',
  'RESOLVER_OPERATOR_KEYSTORE_JSON', 'RESOLVER_OPERATOR_KEYSTORE_PASSWORD']) check('operator', name);
for (const name of ['RESOLVER_PRIVATE_KEY', 'RESOLVER_L2_ACCOUNT_SECRET', 'RESOLVER_L2_ACCOUNT_SALT']) {
  check(`operator (unit ${operator})`, name, operator);
}
for (const name of ['RELEASE_BUCKET', 'L1_RPC_URL', 'AZTEC_NODE_API_KEY', 'NAME_OWNER_KEYSTORE_JSON',
  'NAME_OWNER_KEYSTORE_PASSWORD', 'DOMAIN_OWNER_KEYSTORE_JSON', 'DOMAIN_OWNER_KEYSTORE_PASSWORD']) {
  check('compose and smoke', name);
}
for (const row of rows) {
  console.log([row.ok ? 'ok     ' : 'MISSING', row.job.padEnd(28), row.name.padEnd(36), row.source, row.error ? `(${row.error})` : ''].join('  '));
}
const facts = ['etherplan/table', 'etherplan/bucket', 'etherplan/kms-key-arn', 'records/bucket']
  .map(fact => `${process.env.ZK_FACTS}/${fact}`)
  .concat([process.env.ZK_MANIFEST_BUCKET_FACT]);
let missingFacts = 0;
for (const name of facts) {
  try {
    execFileSync('aws', ['ssm', 'get-parameter', '--name', name, '--output', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    console.log(`ok       ${'fact'.padEnd(28)}  ${name}`);
  } catch {
    missingFacts++;
    console.log(`MISSING  ${'fact'.padEnd(28)}  ${name}`);
  }
}
process.exit(rows.some(row => !row.ok) || missingFacts ? 1 : 0);
