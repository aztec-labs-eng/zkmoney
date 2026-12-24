import assert from "node:assert/strict"
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { prepare, probe } from "./host.mjs"

const VAULT = "0x" + "Ab".repeat(20)
const RELAYER = "0x" + "c1".repeat(20)
const prover = {
  image: "docker.io/azteclabs/aztec@sha256:" + "5".repeat(64),
  host: "10.0.1.7",
  agents: 4,
  network: "mainnet",
  l1_chain_id: 1,
  registry_address: "0x" + "35".repeat(20),
  rollup_version: "2934756905",
  proof_submission_target: "0x" + "77".repeat(20),
  proving_seconds: 600,
}
const release = {
  image_uri:
    "111122223333.dkr.ecr.eu-west-2.amazonaws.com/zkmoney-aztec-relayer-dev@sha256:" +
    "a".repeat(64),
  relay_ledger: "0x" + "1e".repeat(32),
  relay_vault: VAULT,
  oxide_withdrawer: "0x" + "0d".repeat(20),
  enclave_url: "https://enclave.example",
  aztec_node_url_parameter: null,
  prover,
}
const secrets = {
  "/rpc": "https://l1.example/key",
  "/prover-rpc": "https://l1.example/prover-key",
  "/key": "0x" + "9".repeat(64),
  "/publisher": "0x" + "8".repeat(64),
  "/api": "prover-api-key",
}

// A host with its bootstrap file, and an `aws` that serves the release, the parameters and the secrets.
function host({ release: held = release, parameters = {}, mounted = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "relayer-host-"))
  const bootstrapPath = join(dir, "bootstrap.json")
  writeFileSync(
    bootstrapPath,
    JSON.stringify({
      region: "eu-west-2",
      environment: "v6-dev",
      namespace: "AztecRelay/Relayer",
      release_parameter: "/release",
      relayer_address_parameter: "/address",
      secret_arns: {
        "l1-rpc-url": "/rpc",
        "prover-l1-rpc-url": "/prover-rpc",
        "l1-private-key": "/key",
        "prover-publisher-key": "/publisher",
        "prover-node-api-key": "/api",
      },
      probe: { mount: dir, units: ["a.service", "b.service"], status_url: "http://node/status" },
    }),
  )
  const held_parameters = { "/release": JSON.stringify(held), "/address": RELAYER, ...parameters }
  const published = []
  const run = (name, args) => {
    assert.equal(name, "aws")
    const value = (flag) => args[args.indexOf(flag) + 1]
    if (args[0] === "ssm") {
      return Buffer.from(JSON.stringify({ Parameter: { Value: held_parameters[value("--name")] } }))
    }
    if (args[0] === "secretsmanager") {
      return Buffer.from(JSON.stringify({ SecretString: secrets[value("--secret-id")] }))
    }
    published.push({ namespace: value("--namespace"), metrics: JSON.parse(value("--metric-data")) })
    return Buffer.from("")
  }
  const options = {
    bootstrapPath,
    mount: dir,
    runtimeDir: join(dir, "run"),
    run,
    isMount: () => mounted,
  }
  const env = () =>
    Object.fromEntries(
      readFileSync(join(dir, "run", "runtime.env"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    )
  return { dir, bootstrapPath, options, run, env, published }
}

test("the relayer runs against its prover node, with the release's contracts and the unit's key", () => {
  const { dir, options, env } = host()
  prepare("aztec-relayer", options)
  assert.deepEqual(env(), {
    LOG_JSON: "true",
    LOG_LEVEL: "info",
    L1_RPC_URL: "https://l1.example/key",
    RELAYER_PRIVATE_KEY: "0x" + "9".repeat(64),
    AZTEC_NODE_URL: "http://10.0.1.7:8080",
    RELAY_LEDGER: release.relay_ledger,
    RELAY_VAULT: VAULT.toLowerCase(),
    RELAYER_STATE_PATH: `/data/relayer-${VAULT.toLowerCase()}.json`,
    OXIDE_ENCLAVE_URL: "https://enclave.example",
    OXIDE_WITHDRAWER: release.oxide_withdrawer,
    PROVER_NODE_ADMIN_URL: "http://10.0.1.7:8880",
    PROVER_NODE_API_KEY: "prover-api-key",
    PROVING_COST_PER_CHECKPOINT: "0",
    PROVING_SECONDS: "600",
  })
  assert.equal(readFileSync(join(dir, "run", "image"), "utf8"), `${release.image_uri}\n`)
})

test("a relayer without a prover node scans the node its release names and sets no prover", () => {
  const { options, env } = host({
    release: { ...release, prover: null, aztec_node_url_parameter: "/node" },
    parameters: { "/node": "https://node.example" },
  })
  prepare("aztec-relayer", options)
  const written = env()
  assert.equal(written.AZTEC_NODE_URL, "https://node.example")
  assert.deepEqual(
    Object.keys(written).filter((name) => name.startsWith("PROV")),
    [],
  )
})

test("the prover node proves for the relayer through the vault's timestamper", () => {
  const { dir, options, env } = host()
  prepare("aztec-prover-node", options)
  assert.deepEqual(env(), {
    LOG_JSON: "true",
    LOG_LEVEL: "info",
    NETWORK: "mainnet",
    L1_CHAIN_ID: "1",
    REGISTRY_CONTRACT_ADDRESS: prover.registry_address,
    ROLLUP_VERSION: "2934756905",
    ETHEREUM_HOSTS: "https://l1.example/prover-key",
    AZTEC_PORT: "8080",
    AZTEC_ADMIN_PORT: "8880",
    // sha256 of "prover-api-key", the key the relayer sends.
    AZTEC_ADMIN_API_KEY_HASH: "e0f4c2a0c97b5b322158189e20e2403a9059f5059488c8c39ab951cd1daae8fc",
    DATA_DIRECTORY: "/data/node",
    CRS_PATH: "/data/crs",
    BB_WORKING_DIRECTORY: "/data/bb",
    PROVER_BROKER_HOST: "http://127.0.0.1:8081",
    PROVER_AGENT_COUNT: "4",
    PROVER_ID: RELAYER,
    PROVER_PUBLISHER_PRIVATE_KEYS: "0x" + "8".repeat(64),
    PROVER_NODE_PROOF_SUBMISSION_TARGET_ADDRESS: prover.proof_submission_target,
    PROVER_NODE_DISABLE_FULL_EPOCH_PROVING: "true",
  })
  assert.equal(readFileSync(join(dir, "run", "image"), "utf8"), `${prover.image}\n`)
  for (const kept of ["node", "crs", "bb"]) assert.ok(existsSync(join(dir, kept)))
})

test("the prover broker gets the chain and its own port and data", () => {
  const { options, env } = host()
  prepare("aztec-prover-broker", options)
  assert.deepEqual(env(), {
    LOG_JSON: "true",
    LOG_LEVEL: "info",
    NETWORK: "mainnet",
    L1_CHAIN_ID: "1",
    REGISTRY_CONTRACT_ADDRESS: prover.registry_address,
    ROLLUP_VERSION: "2934756905",
    ETHEREUM_HOSTS: "https://l1.example/prover-key",
    AZTEC_PORT: "8081",
    DATA_DIRECTORY: "/data/broker",
  })
})

const refused = [
  ["an unmounted volume", "aztec-relayer", {}, { mounted: false }],
  [
    "an image pinned by tag",
    "aztec-relayer",
    { image_uri: release.image_uri.replace(/@.*/, ":latest") },
  ],
  ["a vault that is no address", "aztec-relayer", { relay_vault: "0x1234" }],
  [
    "an enclave URL with credentials",
    "aztec-relayer",
    { enclave_url: "https://user:pass@enclave.example" },
  ],
  ["a release with no Aztec node", "aztec-relayer", { prover: null }],
  [
    "an Aztec node parameter that holds no URL",
    "aztec-relayer",
    { aztec_node_url_parameter: "/node" },
    { parameters: { "/node": "node.example:8080" } },
  ],
  ["a prover service without a prover", "aztec-prover-node", { prover: null }],
  [
    "a prover image of another registry",
    "aztec-prover-node",
    { prover: { ...prover, image: "evil.example/aztec@sha256:" + "5".repeat(64) } },
  ],
  [
    "a relayer address that is no address",
    "aztec-prover-node",
    {},
    { parameters: { "/address": "0x12" } },
  ],
]
for (const [name, service, change, setup = {}] of refused) {
  test(`prepare refuses ${name} and writes no environment`, () => {
    const { dir, options } = host({ release: { ...release, ...change }, ...setup })
    assert.throws(() => prepare(service, options))
    assert.equal(existsSync(join(dir, "run", "runtime.env")), false)
  })
}

// IMDSv2, then the node's status endpoint.
const answers = (status) => async (url) => {
  if (url.endsWith("/api/token")) return { ok: true, text: async () => "token" }
  if (url.endsWith("/instance-id")) return { ok: true, text: async () => "i-0abc" }
  if (status === "down") throw new Error("connection refused")
  return { ok: status === "up" }
}

const health = [
  ["every service runs and the node answers", { status: "up" }, 1],
  ["a service is stopped", { status: "up", inactive: "b.service" }, 0],
  ["the node's status fails", { status: "failing" }, 0],
  ["the node does not answer", { status: "down" }, 0],
]
for (const [name, { status, inactive }, healthy] of health) {
  test(`probe reports ${healthy} when ${name}`, async () => {
    const { bootstrapPath, run, published } = host()
    await probe({
      bootstrapPath,
      run,
      check: (command, args) => command === "mountpoint" || args.at(-1) !== inactive,
      request: answers(status),
      free: () => 5000,
    })
    const dimensions = [
      { Name: "Environment", Value: "v6-dev" },
      { Name: "InstanceId", Value: "i-0abc" },
    ]
    assert.deepEqual(published, [
      {
        namespace: "AztecRelay/Relayer",
        metrics: [
          { MetricName: "Healthy", Dimensions: dimensions, Value: healthy, Unit: "Count" },
          { MetricName: "DiskFreeBytes", Dimensions: dimensions, Value: 5000, Unit: "Bytes" },
        ],
      },
    ])
  })
}

test("probe reports an unmounted volume as unhealthy with no free space", async () => {
  const { bootstrapPath, run, published } = host()
  await probe({
    bootstrapPath,
    run,
    check: (command) => command !== "mountpoint",
    request: answers("up"),
  })
  assert.deepEqual(
    published[0].metrics.map((metric) => metric.Value),
    [0, 0],
  )
})
