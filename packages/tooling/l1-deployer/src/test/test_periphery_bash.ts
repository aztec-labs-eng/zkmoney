import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';

import { repoRoot, root } from '../lib/commands.js';

// The CLIs that the periphery stages call, faked on PATH. Each answers from the files a test names in its environment.
const fakes = {
  terraform: `case $2 in
  init) ;;
  output) cat "$FAKE_TERRAFORM_OUTPUT" ;;
  plan) printf '%s\\n' "$@" > "\${FAKE_TERRAFORM_PLAN_ARGS:-/dev/null}" ;;
  show) cat "$FAKE_TERRAFORM_PLAN" ;;
  *) exit 2 ;;
esac`,
  aws: `case "$1 $2" in
  'ecr describe-images') echo 'An error occurred (ImageNotFoundException) when calling the DescribeImages operation' >&2; exit 254 ;;
  'ecr get-login-password') echo password ;;
  'ssm get-parameter')
    [[ $6 == "$EXPECTED_BACKEND_FACTS/"* ]] || exit 2
    case "\${6##*/}" in
      table) echo example-table ;;
      bucket) echo example-bucket ;;
      kms-key-arn) echo example-key ;;
      *) exit 2 ;;
    esac ;;
  *) exit 2 ;;
esac`,
  docker: `if [[ $1 == login ]]; then cat > /dev/null; exit 0; fi
[[ $1 == buildx && $2 == build ]] || exit 2
printf '%s\\n' "$PWD" "$@" > "$FAKE_DOCKER_LOG"
while [[ $# -gt 1 ]]; do
  if [[ $1 == --metadata-file ]]; then printf '{"containerimage.digest": "sha256:%s"}' "$FAKE_DIGEST" > "$2"; fi
  shift
done`,
  git: `[[ $1 == -C && $3 == rev-parse && $4 == HEAD ]] || exit 2
echo "$FAKE_COMMIT"`,
};

function workspace(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'periphery-bash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 });
  }
  const file = (name: string, content: unknown) => {
    const filePath = path.join(dir, name);
    writeFileSync(filePath, JSON.stringify(content));
    return filePath;
  };
  const run = (args: string[], env: Record<string, string | undefined>) =>
    spawnSync('bash', args, {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, HOME: os.homedir(), ...env },
    });
  return { dir, file, run };
}

const output = (value: unknown, type: unknown) => ({ sensitive: false, type, value });
const wrapped = (outputs: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(outputs).map(([name, value]) => [name, { value }]));

test('permanent Etherplan backends still load their own facts, region, confirmations and scope', t => {
  const w = workspace(t);
  const project = `parity-${process.pid}`;
  t.after(() => rmSync(path.join(root, 'etherplan', project), { recursive: true, force: true }));
  for (const [environment, facts, confirmations] of [
    ['devnext', '/obsidion/dev/facts/oxide-periphery/devnext', 1],
    ['v6-dev', '/obsidion/dev/facts/oxide-periphery/dev', 1],
    ['v6-prod', '/obsidion/prod/facts/oxide-periphery/prod', 3],
    ['v6-staging', '/obsidion/staging/facts/oxide-periphery/staging', 1],
  ] as const) {
    const backend = w.run(['bash/etherplan/etherplan_backend_config.sh', project, environment], {
      TARGET_ENVIRONMENT: environment,
      EXPECTED_BACKEND_FACTS: `${facts}/etherplan`,
    });
    assert.equal(backend.status, 0, backend.stderr);
    assert.deepEqual(JSON.parse(readFileSync(backend.stdout.trim(), 'utf8')), {
      kind: 'aws',
      region: 'eu-west-2',
      tableName: 'example-table',
      bucket: 'example-bucket',
      kmsKeyId: 'example-key',
      confirmations,
      scope: { project, environment, label: 'main' },
    });
  }
});

test('the permanent periphery Terraform root refuses playground workspaces', t => {
  const w = workspace(t);
  const init = w.run(['-c', 'source bash/lib/periphery_root.sh && periphery_init'], {
    TARGET_ENVIRONMENT: 'plyg-migr-a',
  });
  assert.equal(init.status, 2, init.stderr);
  assert.match(init.stderr, /permanent periphery Terraform root does not deploy playgrounds/);
});

test('general Etherplan commands refuse playground apply even when given named signer inputs', t => {
  const w = workspace(t);
  const scope = 'plyg-migr-a';
  const inputs = w.file('inputs.json', { environment: scope });
  for (const args of [
    ['bash/etherplan/run_deployment_root.sh', 'apply', scope, inputs],
    ['bash/etherplan/run_etherplan.sh', 'apply', 'etherplan/deployment', scope],
    ['bash/etherplan/run_etherplan.sh', 'all', 'etherplan/deployment', scope],
  ]) {
    const run = w.run(args, { TARGET_ENVIRONMENT: scope, NAMED_SIGNER_PRIVATE_KEYS: '{}' });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /Playground apply requires the protected owner apply path/);
  }
});

test('Playground planning refuses variable overrides and requires root input evidence', t => {
  const w = workspace(t);
  const command = ['bash/etherplan/run_etherplan.sh', 'plan', 'etherplan/deployment', 'plyg-migr-a'];
  for (const [flags, message] of [
    [['--var', 'chainId=1'], /only the variables pinned by the root inputs/],
    [[], /PERIPHERY_ROOT_INPUTS is required/],
  ] as const) {
    const result = w.run([...command, ...flags], { TARGET_ENVIRONMENT: 'plyg-migr-a' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test('playground dry planning strips keys before invoking tools and rejects an unfinished plan', t => {
  const w = workspace(t);
  const scope = `plyg-dry${process.pid}`;
  const files = path.join(root, 'etherplan/deployment/.etherplan', scope);
  t.after(() => rmSync(files, { recursive: true, force: true }));
  writeFileSync(
    path.join(w.dir, 'bin/node'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ -v NAMED_SIGNER_PRIVATE_KEYS || -v PORTAL_OWNER_KEYSTORE_JSON || -v DEPLOYER_PRIVATE_KEY ]]; then
  echo 'child received signing material' >&2
  exit 9
fi
case "$2 $\{3:-}" in
  'periphery_context root-inputs') echo "$PERIPHERY_ROOT_INPUTS" ;;
  'periphery_context destination') echo '{"l1RpcUrl":"https://rpc.example"}' ;;
  'periphery_context backend') echo '{"region":"eu-west-2"}' ;;
  validate*|init*) ;;
  unfinished*)
    [[ " $* " != *' --out '* ]]
    echo '{"planHash":"older-plan"}'
    ;;
  *) exit 9 ;;
esac
`,
    { mode: 0o755 },
  );
  const result = w.run(['bash/etherplan/run_etherplan.sh', 'plan', 'etherplan/deployment', scope], {
    TARGET_ENVIRONMENT: scope,
    PERIPHERY_ROOT_INPUTS: w.file('inputs.json', {}),
    ETHERPLAN_DEPLOYERS: '0x1111111111111111111111111111111111111111',
    ETHERPLAN_MAX_SPEND_WEI: '1',
    NAMED_SIGNER_PRIVATE_KEYS: 'must-not-leak',
    PORTAL_OWNER_KEYSTORE_JSON: 'must-not-leak',
    DEPLOYER_PRIVATE_KEY: 'must-not-leak',
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /cannot resume an unfinished plan/);
  assert.equal(existsSync(path.join(files, 'plan.json')), false);
});

const resolver = {
  environment: 'v6-staging',
  target: 'staging',
  operator_id: 'op1',
  aws_region: 'eu-west-2',
  gateway_security_group_id: 'sg-0123456789abcdef0',
  bootstrap_instance_id: null,
  secret_arns: { 'db-app': 'arn:aws:secretsmanager:eu-west-2:123456789012:secret:zkmoney-staging-op1-db-app' },
};
const relayer = {
  environment: 'v6-staging',
  target: 'staging',
  relayer_id: 'r1',
  aws_region: 'eu-west-2',
  portal: `0x${'a'.repeat(40)}`,
  relayer_security_group_id: 'sg-0fedcba9876543210',
};
// terraform output -json of iac/oxide-periphery, which wraps each root output as {sensitive, type, value}.
const terraformOutput = {
  records_bucket: output('zkmoney-staging-records', 'string'),
  resolver: output(resolver, [
    'object',
    {
      aws_region: 'string',
      bootstrap_instance_id: 'string',
      environment: 'string',
      gateway_security_group_id: 'string',
      operator_id: 'string',
      secret_arns: ['object', { 'db-app': 'string' }],
      target: 'string',
    },
  ]),
  relayers: output({ r1: relayer }, [
    'object',
    {
      r1: [
        'object',
        {
          aws_region: 'string',
          environment: 'string',
          portal: 'string',
          relayer_id: 'string',
          relayer_security_group_id: 'string',
          target: 'string',
        },
      ],
    },
  ]),
};
const relayerConfig = {
  environment: 'v6-staging',
  relayer_id: 'r1',
  aws_region: 'eu-west-2',
  portal: `0x${'A'.repeat(40)}`,
  major_version: '6',
  rollup_version: '1',
  manifest_url: 'https://oxide.staging.zk.money/v1/v6-staging/releases.json',
  policy: {},
};

test('build_service_image builds from the repository root', t => {
  const w = workspace(t);
  const repository = '123456789012.dkr.ecr.eu-west-2.amazonaws.com/zkmoney-resolver-service-staging';
  const digest = 'b'.repeat(64);
  const commit = 'c'.repeat(40);
  const log = path.join(w.dir, 'docker.log');
  const image = path.join(w.dir, 'image.json');
  const result = w.run(['bash/shared/build_service_image.sh', 'resolver-service', repository, image], {
    FAKE_DOCKER_LOG: log,
    FAKE_DIGEST: digest,
    FAKE_COMMIT: commit,
  });
  assert.equal(result.status, 0, result.stderr);
  const [context, ...args] = readFileSync(log, 'utf8').trimEnd().split('\n');
  assert.equal(context, repoRoot);
  const dockerfile = args[args.indexOf('--file') + 1];
  assert.equal(dockerfile, 'packages/backend/Dockerfile.oxide-periphery');
  assert.ok(existsSync(path.join(context, dockerfile)));
  assert.equal(args.at(-1), '.');
  assert.deepEqual(JSON.parse(readFileSync(image, 'utf8')), {
    service: 'resolver-service',
    image: `${repository}@sha256:${digest}`,
    digest: `sha256:${digest}`,
    tag: `git-${commit}`,
    sourceCommit: commit,
  });
});

test('periphery_output gives the resolver stages the outputs of the resolver', t => {
  const w = workspace(t);
  const file = path.join(w.dir, 'resolver-outputs.json');
  const result = w.run(['-c', 'source bash/lib/periphery_root.sh && periphery_output resolver "$1"', 'bash', file], {
    FAKE_TERRAFORM_OUTPUT: w.file('outputs.json', terraformOutput),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), wrapped(resolver));
});

test('periphery_output gives the relayer stages the outputs of their relayer', t => {
  const w = workspace(t);
  const out = path.join(w.dir, 'out');
  const result = w.run(
    [
      '-c',
      `source bash/lib/relayer_common.sh && relayer_load "$1" "$2" && relayer_tf_outputs runtime > /dev/null &&
        relayer_check_outputs foundation "$relayer_out/runtime-outputs.json" &&
        relayer_check_outputs runtime "$relayer_out/runtime-outputs.json"`,
      'bash',
      w.file('relayer.json', relayerConfig),
      out,
    ],
    { FAKE_TERRAFORM_OUTPUT: w.file('outputs.json', terraformOutput) },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'runtime-outputs.json'), 'utf8')), wrapped(relayer));
});

test('periphery_output writes {} for a service the root does not run', t => {
  const w = workspace(t);
  const outputs = w.file('outputs.json', {
    records_bucket: terraformOutput.records_bucket,
    relayers: output({}, ['object', {}]),
  });
  for (const service of ['resolver', 'relayers.r1']) {
    const file = path.join(w.dir, `${service}.json`);
    const result = w.run(
      ['-c', 'source bash/lib/periphery_root.sh && periphery_output "$1" "$2"', 'bash', service, file],
      { FAKE_TERRAFORM_OUTPUT: outputs },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {}, service);
  }
});

const collector = 'module.oxide_periphery.module.otel_collector';
const producerRule = (producer: string) =>
  `${collector}.aws_vpc_security_group_ingress_rule.otlp_from_producer["${producer}"]`;
// A plan that creates the addresses, beside the reads and no-ops that every plan of the root carries.
const plan = (created: string[]) => ({
  format_version: '1.2',
  resource_changes: [
    { address: 'data.aws_ssm_parameters_by_path.release', change: { actions: ['read'] } },
    { address: `${collector}.aws_security_group.collector`, change: { actions: ['no-op'] } },
    ...created.map(address => ({ address, change: { actions: ['create'] } })),
  ],
});

test('a service release may add its own collector rule and no other collector change', t => {
  const stages = [
    {
      script: `source bash/lib/resolver_common.sh && resolver_load_namespace && periphery_target=staging &&
        periphery_plan "$1" "$2" "\${resolver_scopes[@]}"`,
      args: (w: ReturnType<typeof workspace>) => [
        w.file('release.tfvars.json', {}),
        path.join(w.dir, 'resolver.tfplan'),
      ],
      env: { TARGET_ENVIRONMENT: 'v6-staging', OPERATOR_ID: 'op1' },
      allowed: [
        'module.oxide_periphery.module.resolver[0].aws_security_group.gateway',
        'aws_ssm_parameter.release["resolver"]',
        producerRule('resolver-gateway'),
      ],
      refused: [`${collector}.aws_ecs_service.collector`, producerRule('relayer-r1')],
    },
    {
      script: `source bash/lib/relayer_common.sh && relayer_load "$1" "$2" && periphery_target=staging &&
        periphery_plan "$3" "$4" "\${relayer_scopes[@]}"`,
      args: (w: ReturnType<typeof workspace>) => [
        w.file('relayer.json', relayerConfig),
        path.join(w.dir, 'out'),
        w.file('release.tfvars.json', {}),
        path.join(w.dir, 'relayer.tfplan'),
      ],
      env: {},
      allowed: [
        'module.oxide_periphery.module.relayer["r1"].aws_instance.relayer',
        'aws_ssm_parameter.relayer_release["r1"]',
        producerRule('relayer-r1'),
      ],
      refused: [
        `${collector}.aws_ecs_task_definition.collector`,
        producerRule('relayer-r10'),
        producerRule('resolver-gateway'),
      ],
    },
  ];
  for (const stage of stages) {
    const w = workspace(t);
    const run = (created: string[]) =>
      w.run(['-c', stage.script, 'bash', ...stage.args(w)], {
        ...stage.env,
        FAKE_TERRAFORM_PLAN: w.file('plan.json', plan(created)),
      });
    const result = run(stage.allowed);
    assert.equal(result.status, 0, result.stderr);
    for (const address of stage.refused) {
      const refusal = run([...stage.allowed, address]);
      assert.equal(refusal.status, 1, address);
      assert.ok(refusal.stderr.includes(`The plan changes ${address}, outside `), refusal.stderr);
    }
  }
});

test('a relayer release plans only its own addresses', t => {
  const w = workspace(t);
  const out = path.join(w.dir, 'out');
  mkdirSync(out);
  writeFileSync(path.join(out, 'relayer-image.json'), JSON.stringify({ digest: `sha256:${'d'.repeat(64)}` }));
  const own = [
    'module.oxide_periphery.module.relayer["r1"]',
    'aws_ssm_parameter.relayer_release["r1"]',
    producerRule('relayer-r1'),
  ] as const;
  const args = path.join(w.dir, 'plan-args');
  const result = w.run(['bash/relayer/apply_relayer.sh', w.file('relayer.json', relayerConfig), out, 'plan'], {
    TF_DATA_DIR: path.join(w.dir, 'tf'),
    FAKE_TERRAFORM_OUTPUT: w.file('outputs.json', terraformOutput),
    FAKE_TERRAFORM_PLAN: w.file('plan.json', plan([`${own[0]}.aws_instance.relayer`, own[1], own[2]])),
    FAKE_TERRAFORM_PLAN_ARGS: args,
  });
  assert.equal(result.status, 0, result.stderr);
  const targets = readFileSync(args, 'utf8')
    .split('\n')
    .filter(arg => arg.startsWith('-target='))
    .map(arg => arg.slice('-target='.length));
  assert.deepEqual(targets, own);
});
