// Runs the run: steps of deploy-oxide-periphery.yml's preflight and root jobs locally, as GitHub would, up to a named
// step (ZKM-2272 follow-up). Usage: node run_workflow.mjs CONFIG_JSON
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const yaml = createRequire(config.yamlFrom)('js-yaml');
const workflow = yaml.load(readFileSync(path.join(config.repo, '.github/workflows/deploy-oxide-periphery.yml'), 'utf8'));
mkdirSync(config.out, { recursive: true, mode: 0o700 });
const ctx = {
  inputs: config.inputs,
  github: { workspace: config.repo, run_id: '0', sha: config.sha, ref: config.ref },
  secrets: {}, vars: {}, needs: {}, steps: {}, env: {},
};
const lookup = ref => ref.split('.').reduce((value, key) => (value == null ? undefined : value[key]), ctx);
function term(text) {
  text = text.trim();
  const format = /^format\('([^']*)',\s*(.+)\)$/.exec(text);
  if (format) return format[1].replace('{0}', String(term(format[2]) ?? ''));
  const literal = /^'([^']*)'$/.exec(text);
  if (literal) return literal[1];
  if (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(text)) return lookup(text);
  throw new Error('unsupported expression: ' + text);
}
const evaluate = expr => expr.split('||').map(term).find(value => value !== undefined && value !== '' && value !== null) ?? '';
const interpolate = value => typeof value === 'string' ? value.replace(/\$\{\{(.+?)\}\}/g, (_, expr) => String(evaluate(expr))) : String(value);
const evalEnv = env => Object.fromEntries(Object.entries(env ?? {}).map(([key, value]) => [key, interpolate(value)]));
function parseFile(file) {
  const values = {};
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const body = [];
      while (lines[++i] !== heredoc[2]) body.push(lines[i]);
      values[heredoc[1]] = body.join('\n');
    } else if (lines[i].includes('=')) {
      values[lines[i].slice(0, lines[i].indexOf('='))] = lines[i].slice(lines[i].indexOf('=') + 1);
    }
  }
  return values;
}
const workflowEnv = evalEnv(workflow.env);
ctx.env = { ...workflowEnv };
const report = [];
for (const jobName of ['preflight', 'root']) {
  const job = workflow.jobs[jobName];
  ctx.steps = {};
  const jobEnv = evalEnv(job.env);
  const githubEnv = {};
  let index = 0;
  for (const step of job.steps) {
    index++;
    const name = step.name ?? step.uses;
    if (config.stopBefore.includes(name)) { report.push({ job: jobName, step: name, action: 'stopped before' }); break; }
    if (!step.run) { report.push({ job: jobName, step: name, action: 'skipped (uses)' }); continue; }
    if (config.skip.includes(name)) { report.push({ job: jobName, step: name, action: 'skipped' }); continue; }
    ctx.env = { ...workflowEnv, ...jobEnv };
    const stepEnv = evalEnv(step.env);
    const files = Object.fromEntries(['GITHUB_OUTPUT', 'GITHUB_ENV', 'GITHUB_STEP_SUMMARY'].map(key => {
      const file = path.join(config.out, jobName + '-' + index + '-' + key.toLowerCase());
      writeFileSync(file, '', { mode: 0o600 });
      return [key, file];
    }));
    const env = { ...config.baseEnv, GITHUB_WORKSPACE: config.repo, GITHUB_SHA: config.sha, GITHUB_REF: config.ref,
      ...githubEnv, ...workflowEnv, ...jobEnv, ...stepEnv, ...files };
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', interpolate(step.run)],
      { cwd: config.repo, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const clean = text => (text ?? '').split('\n').filter(line => !line.startsWith('::add-mask::')).join('\n');
    writeFileSync(path.join(config.out, jobName + '-' + index + '.log'), clean(result.stdout) + '\n--- stderr ---\n' + clean(result.stderr), { mode: 0o600 });
    Object.assign(githubEnv, parseFile(files.GITHUB_ENV));
    if (step.id) ctx.steps[step.id] = { outputs: parseFile(files.GITHUB_OUTPUT) };
    report.push({ job: jobName, step: name, action: 'ran', status: result.status });
    if (result.status !== 0) { console.log(JSON.stringify(report, null, 1)); process.exit(1); }
  }
  ctx.needs[jobName] = { outputs: Object.fromEntries(Object.entries(job.outputs ?? {}).map(([key, value]) => [key, interpolate(value)])) };
}
writeFileSync(path.join(config.out, 'needs.json'), JSON.stringify(ctx.needs, null, 1), { mode: 0o600 });
console.log(JSON.stringify(report, null, 1));

