import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, "../../../../..")
const release = "iac/modules/oxide-periphery/relayer/release"
const deployerBash = "packages/tooling/l1-deployer/bash"

const id = "rly-1"
const digest = `sha256:${"d".repeat(64)}`
const repository = "123456789012.dkr.ecr.eu-west-2.amazonaws.com/zkmoney-aztec-relayer-test"
const nodeParameter = "/obsidion/dev/oxide-periphery/test/deploy/AZTEC_NODE_URL"
const timestamper = `0x${"7".repeat(40)}`
const target = {
  target: "test",
  tier: "dev",
  awsAccountId: "123456789012",
  awsRegion: "eu-west-2",
  l1ChainId: 11155111,
  oxidePeriphery: { oxideEnvironment: "v6-test", manifestCdnDomain: "cdn.test.invalid" },
}
// The deployment that the release names, after another one of the same manifest.
const deployment = {
  label: "dep-1",
  relayLedger: `0x${"a".repeat(64)}`,
  relayVault: `0x${"b".repeat(40)}`,
  oxideWithdrawer: `0x${"c".repeat(40)}`,
  enclaveUrl: "https://enclave.test.invalid",
  rollupVersion: "1",
  chainId: "11155111",
}
const manifest = {
  deployments: [{ ...deployment, label: "dep-0", relayVault: `0x${"e".repeat(40)}` }, deployment],
}

// The CLIs that the release calls, faked on PATH. Each answers from the files in $FAKES.
const fakes = {
  aws: `case "$1 $2" in
  'sts get-caller-identity') echo ${target.awsAccountId} ;;
  'ec2 wait') ;;
  'ssm describe-instance-information') echo Online ;;
  'ssm send-command') echo command-1 ;;
  'ssm get-command-invocation') echo Success ;;
  *) exit 2 ;;
esac`,
  cast: `echo ${timestamper}`,
  curl: `while [[ $# -gt 1 ]]; do
  if [[ $1 == -o ]]; then cp "$FAKES/manifest.json" "$2"; fi
  shift
done`,
  docker: "exit 2",
  // The deployer's CLI. Any other script runs on the real node.
  node: `[[ $1 == dist/cli.js || $1 == */dist/cli.js ]] || exec "$REAL_NODE" "$@"
case $2 in
  load_aws_params)
    echo "export L1_RPC_URL='http://l1.test.invalid'"
    echo "export OPERATIONS_FUNDER_PRIVATE_KEY='0x01'"
    ;;
  seed_aws_params) ;;
  fund_l1_key) echo '{"recipient": "0x${"1".repeat(40)}"}' ;;
  *) exit 2 ;;
esac`,
  sleep: "",
  terraform: `case $2 in
  init) ;;
  plan) printf '%s\\n' "$@" > "$FAKES/plan-args" ;;
  show) cat "$FAKES/plan.json" ;;
  apply) printf '%s' "\${@: -1}" > "$FAKES/applied" ;;
  output) cat "$FAKES/outputs.json" ;;
  *) exit 2 ;;
esac`,
}

const own = [
  `module.oxide_periphery.module.aztec_relayer["${id}"]`,
  `aws_ssm_parameter.aztec_relayer_release["${id}"]`,
]
const collector = "module.oxide_periphery.module.otel_collector"

// Runs deploy.sh in a checkout that holds only what it reads: itself, the deployer's bash, one
// target and a build_image.sh that pushes nothing. `created` are the addresses that the plan of the
// root creates, beside the reads and no-ops that every plan of the root carries.
function releaseRelayer(t, { created, prover = false }) {
  const dir = mkdtempSync(join(tmpdir(), "relayer-release-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, "repo")
  const state = join(dir, "fakes")
  const bin = join(dir, "bin")
  const out = join(dir, "out")
  for (const made of [
    join(root, release),
    join(root, "iac/oxide-periphery"),
    join(root, "targets"),
    state,
    bin,
  ]) {
    mkdirSync(made, { recursive: true })
  }
  cpSync(join(here, "deploy.sh"), join(root, release, "deploy.sh"))
  cpSync(join(repo, deployerBash), join(root, deployerBash), { recursive: true })
  writeFileSync(
    join(root, release, "build_image.sh"),
    `printf '{"image": "%s@${digest}", "digest": "${digest}"}' "$2" > "$3"\n`,
  )
  writeFileSync(join(root, "targets/test.json"), JSON.stringify(target))
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, {
      mode: 0o755,
    })
  }
  const fake = (name, content) => writeFileSync(join(state, name), JSON.stringify(content))
  fake("manifest.json", manifest)
  fake("plan.json", {
    format_version: "1.2",
    resource_changes: [
      { address: "data.aws_ssm_parameters_by_path.release", change: { actions: ["read"] } },
      { address: `${collector}.aws_security_group.collector`, change: { actions: ["no-op"] } },
      ...created.map((address) => ({ address, change: { actions: ["create"] } })),
    ],
  })
  const outputs = {
    instance_id: "i-0123456789abcdef0",
    prover_instance_id: prover ? "i-0fedcba9876543210" : null,
  }
  fake("outputs.json", { relayers: { sensitive: false, value: { [id]: outputs } } })
  const size = prover
    ? {
        PROVER_INSTANCE_TYPE: "m7i.8xlarge",
        PROVER_DATA_VOLUME_GB: "500",
        PROVER_AGENTS: "4",
        PROVING_SECONDS: "600",
      }
    : { AZTEC_NODE_URL_PARAMETER: nodeParameter }
  const result = spawnSync("bash", [join(root, release, "deploy.sh")], {
    encoding: "utf8",
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      REAL_NODE: process.execPath,
      FAKES: state,
      TF_DATA_DIR: join(dir, "tf"),
      TARGET_ENVIRONMENT: target.oxidePeriphery.oxideEnvironment,
      RELAYER_ID: id,
      MAJOR_VERSION: "6",
      DEPLOYMENT_ID: deployment.label,
      RELAYER_ECR_REPOSITORY: repository,
      OUT_DIR: out,
      ...size,
    },
  })
  const planArgs = existsSync(join(state, "plan-args"))
    ? readFileSync(join(state, "plan-args"), "utf8").split("\n")
    : []
  const planArg = (flag) =>
    planArgs.filter((arg) => arg.startsWith(flag)).map((arg) => arg.slice(flag.length))
  const applied = existsSync(join(state, "applied"))
    ? readFileSync(join(state, "applied"), "utf8")
    : undefined
  return { ...result, planArg, applied }
}

const releases = [
  ["without a prover node", { prover: false, created: [`${own[0]}.aws_instance.relayer`, own[1]] }],
  [
    "with a prover node",
    {
      prover: true,
      created: [`${own[0]}.aws_instance.relayer`, `${own[0]}.aws_instance.prover[0]`, own[1]],
    },
  ],
]
for (const [name, { prover, created }] of releases) {
  test(`a relayer release ${name} plans only its own addresses and applies that plan`, (t) => {
    const result = releaseRelayer(t, { created, prover })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.planArg("-target="), own)
    assert.deepEqual(result.planArg("-out="), [result.applied])
    const [varFile] = result.planArg("-var-file=")
    assert.deepEqual(JSON.parse(readFileSync(varFile, "utf8")), {
      relayers: {
        [id]: {
          image_digest: digest,
          relay_ledger: deployment.relayLedger,
          relay_vault: deployment.relayVault,
          oxide_withdrawer: deployment.oxideWithdrawer,
          enclave_url: deployment.enclaveUrl,
          aztec_node_url_parameter: prover ? null : nodeParameter,
          prover: prover
            ? {
                instance_type: "m7i.8xlarge",
                data_volume_gb: 500,
                agents: 4,
                rollup_version: deployment.rollupVersion,
                proof_submission_target: timestamper,
                proving_seconds: 600,
              }
            : null,
        },
      },
    })
  })
}

// The relayer has no rule of its own in the collector, so its release may change nothing there.
const refused = [
  ["the collector", `${collector}.aws_ecs_task_definition.collector`],
  [
    "a collector rule",
    `${collector}.aws_vpc_security_group_ingress_rule.otlp_from_producer["resolver-gateway"]`,
  ],
  [
    "a relayer whose ID starts with its own",
    `module.oxide_periphery.module.aztec_relayer["${id}0"].aws_instance.relayer`,
  ],
  ["the release record of another relayer", `aws_ssm_parameter.aztec_relayer_release["${id}0"]`],
  ["the resolver", "module.oxide_periphery.module.resolver[0].aws_lambda_function.gateway[0]"],
]
for (const [name, address] of refused) {
  test(`a relayer release applies no plan that changes ${name}`, (t) => {
    const result = releaseRelayer(t, {
      created: [`${own[0]}.aws_instance.relayer`, own[1], address],
    })
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(`The plan changes ${address}, outside `), result.stderr)
    assert.equal(result.applied, undefined)
  })
}
