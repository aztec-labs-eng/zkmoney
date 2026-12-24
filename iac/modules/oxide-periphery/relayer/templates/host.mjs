// Runs on the hosts of one relayer unit. Before a service starts, `prepare SERVICE` writes its container's image and
// environment from the unit's release and secrets. `probe` publishes the host's health.
import { spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const BOOTSTRAP = "/etc/aztec-relay/bootstrap.json"
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const DECIMAL = /^(0|[1-9][0-9]*)$/

function command(name, args) {
  const result = spawnSync(name, args, { maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`${name} ${args[0]} failed`)
  return result.stdout
}

function succeeds(name, args) {
  return spawnSync(name, args).status === 0
}

function awsJson(run, ...args) {
  return JSON.parse(run("aws", [...args, "--output", "json"]).toString("utf8"))
}

function secret(run, secretId, name, region) {
  if (typeof secretId !== "string") throw new Error(`The host has no ${name} secret`)
  const value = awsJson(
    run,
    "secretsmanager",
    "get-secret-value",
    "--secret-id",
    secretId,
    "--region",
    region,
  ).SecretString?.trim()
  if (!value) throw new Error(`The ${name} secret is empty`)
  return value
}

function parameter(run, name, region) {
  const value = awsJson(
    run,
    "ssm",
    "get-parameter",
    "--name",
    name,
    "--region",
    region,
  ).Parameter?.Value?.trim()
  if (!value) throw new Error(`The parameter ${name} is empty`)
  return value
}

function field(value, pattern, name) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`The release has an invalid ${name}`)
  }
  return value
}

function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`The release has an invalid ${name}`)
  return String(value)
}

function envFile(entries) {
  return Object.entries(entries)
    .map(([name, value]) => {
      if (typeof value !== "string" || !value || /[\r\n\0]/.test(value)) {
        throw new Error(`An invalid value was supplied for ${name}`)
      }
      return `${name}=${value}\n`
    })
    .join("")
}

function atomicWrite(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(temporary, "wx", 0o600)
    writeFileSync(fd, value)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, path)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (existsSync(temporary)) rmSync(temporary)
  }
}

function proverHost(prover) {
  return field(prover.host, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/, "prover host")
}

function relayerEnv(release, read) {
  const { prover } = release
  const vault = field(release.relay_vault, ADDRESS, "RelayVault address").toLowerCase()
  const enclave = field(release.enclave_url, /^https:\/\/[^/@?#]+($|\/)/, "enclave URL")
  if (enclave.includes("@")) throw new Error("The release has an invalid enclave URL")
  let node
  if (release.aztec_node_url_parameter) {
    node = read.parameter(release.aztec_node_url_parameter)
    if (!/^https?:\/\/[^\s@]+$/.test(node)) {
      throw new Error("The Aztec node parameter holds no credential-free URL")
    }
  } else if (prover) node = `http://${proverHost(prover)}:8080`
  else throw new Error("The release names no Aztec node")
  const env = {
    LOG_JSON: "true",
    LOG_LEVEL: "info",
    L1_RPC_URL: read.secret("l1-rpc-url"),
    RELAYER_PRIVATE_KEY: read.secret("l1-private-key"),
    AZTEC_NODE_URL: node,
    RELAY_LEDGER: field(release.relay_ledger, /^0x[0-9a-fA-F]{64}$/, "RelayLedger address"),
    RELAY_VAULT: vault,
    // One state file per vault, as aztec-relay's Helm chart names it.
    RELAYER_STATE_PATH: `/data/relayer-${vault}.json`,
    OXIDE_ENCLAVE_URL: enclave,
    OXIDE_WITHDRAWER: field(release.oxide_withdrawer, ADDRESS, "OxideWithdrawer address"),
  }
  if (!prover) return env
  return {
    ...env,
    PROVER_NODE_ADMIN_URL: `http://${proverHost(prover)}:8880`,
    PROVER_NODE_API_KEY: read.secret("prover-node-api-key"),
    // The wallet's fee cut carries the price of a faster withdrawal, so a tip only has to pay for the proof's gas.
    PROVING_COST_PER_CHECKPOINT: "0",
    PROVING_SECONDS: count(prover.proving_seconds, "proving time"),
  }
}

function proverEnv(service, release, read, bootstrap) {
  const { prover } = release
  if (!prover) throw new Error("The release has no prover node")
  const shared = {
    LOG_JSON: "true",
    LOG_LEVEL: "info",
    NETWORK: field(prover.network, /^[a-z][a-z0-9-]*$/, "network"),
    L1_CHAIN_ID: count(prover.l1_chain_id, "L1 chain ID"),
    REGISTRY_CONTRACT_ADDRESS: field(prover.registry_address, ADDRESS, "registry address"),
    ROLLUP_VERSION: field(prover.rollup_version, DECIMAL, "rollup version"),
    // The image logs this URL when a request fails, so its key is the prover's own.
    ETHEREUM_HOSTS: read.secret("prover-l1-rpc-url"),
  }
  if (service === "aztec-prover-broker") {
    return { ...shared, AZTEC_PORT: "8081", DATA_DIRECTORY: "/data/broker" }
  }
  return {
    ...shared,
    AZTEC_PORT: "8080",
    AZTEC_ADMIN_PORT: "8880",
    AZTEC_ADMIN_API_KEY_HASH: createHash("sha256")
      .update(read.secret("prover-node-api-key"))
      .digest("hex"),
    DATA_DIRECTORY: "/data/node",
    CRS_PATH: "/data/crs",
    BB_WORKING_DIRECTORY: "/data/bb",
    PROVER_BROKER_HOST: "http://127.0.0.1:8081",
    PROVER_AGENT_COUNT: count(prover.agents, "agent count"),
    // The vault pays a latency tip to the checkpoint's first prover, so the prover ID is the relayer's address.
    PROVER_ID: field(
      read.parameter(bootstrap.relayer_address_parameter),
      ADDRESS,
      "relayer address",
    ),
    PROVER_PUBLISHER_PRIVATE_KEYS: read.secret("prover-publisher-key"),
    PROVER_NODE_PROOF_SUBMISSION_TARGET_ADDRESS: field(
      prover.proof_submission_target,
      ADDRESS,
      "proof submission target",
    ),
    // The node proves only what the relayer asks for.
    PROVER_NODE_DISABLE_FULL_EPOCH_PROVING: "true",
  }
}

const proverImage = (release) =>
  field(release.prover?.image, /^docker\.io\/azteclabs\/aztec@sha256:[0-9a-f]{64}$/, "prover image")

// Each service's volume, the directories it keeps there, its image and its environment.
const SERVICES = {
  "aztec-relayer": {
    mount: "/var/lib/aztec-relayer",
    dirs: [],
    image: (release) =>
      field(
        release.image_uri,
        /^[^/]+\.amazonaws\.com\/[^@]+@sha256:[0-9a-f]{64}$/,
        "relayer image",
      ),
    env: relayerEnv,
  },
  "aztec-prover-broker": {
    mount: "/var/lib/aztec-prover",
    dirs: ["broker"],
    image: proverImage,
    env: (...args) => proverEnv("aztec-prover-broker", ...args),
  },
  "aztec-prover-node": {
    mount: "/var/lib/aztec-prover",
    dirs: ["node", "crs", "bb"],
    image: proverImage,
    env: (...args) => proverEnv("aztec-prover-node", ...args),
  },
}

export function prepare(
  service,
  {
    bootstrapPath = BOOTSTRAP,
    mount = SERVICES[service]?.mount,
    runtimeDir = `/run/${service}`,
    run = command,
    isMount = (path) => succeeds("mountpoint", ["-q", path]),
  } = {},
) {
  const spec = SERVICES[service]
  if (!spec) throw new Error(`Unknown service ${service}`)
  const bootstrap = JSON.parse(readFileSync(bootstrapPath, "utf8"))
  const { region } = bootstrap
  const read = {
    secret: (name) => secret(run, bootstrap.secret_arns[name], name, region),
    parameter: (name) => parameter(run, name, region),
  }
  const release = JSON.parse(read.parameter(bootstrap.release_parameter))
  const image = spec.image(release)
  if (!isMount(mount)) throw new Error(`The volume of ${service} is not mounted`)
  const env = envFile(spec.env(release, read, bootstrap))
  for (const dir of spec.dirs) mkdirSync(`${mount}/${dir}`, { recursive: true })
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
  atomicWrite(`${runtimeDir}/runtime.env`, env)
  atomicWrite(`${runtimeDir}/image`, `${image}\n`)
}

function freeBytes(path) {
  const stat = statfsSync(path)
  return stat.bavail * stat.bsize
}

export async function probe({
  bootstrapPath = BOOTSTRAP,
  run = command,
  check = succeeds,
  request = fetch,
  free = freeBytes,
} = {}) {
  const bootstrap = JSON.parse(readFileSync(bootstrapPath, "utf8"))
  const { mount, units, status_url: statusUrl } = bootstrap.probe
  const mounted = check("mountpoint", ["-q", mount])
  let healthy = mounted && units.every((unit) => check("systemctl", ["is-active", "--quiet", unit]))
  if (healthy && statusUrl) {
    healthy = await request(statusUrl, { signal: AbortSignal.timeout(5000) }).then(
      (response) => response.ok,
      () => false,
    )
  }
  const metadata = "http://169.254.169.254/latest"
  const tokenResponse = await request(`${metadata}/api/token`, {
    method: "PUT",
    headers: { "X-aws-ec2-metadata-token-ttl-seconds": "60" },
    signal: AbortSignal.timeout(2000),
  })
  if (!tokenResponse.ok) throw new Error("Instance metadata token request failed")
  const token = await tokenResponse.text()
  const instanceResponse = await request(`${metadata}/meta-data/instance-id`, {
    headers: { "X-aws-ec2-metadata-token": token },
    signal: AbortSignal.timeout(2000),
  })
  if (!instanceResponse.ok) throw new Error("Instance metadata request failed")
  const dimensions = [
    { Name: "Environment", Value: bootstrap.environment },
    { Name: "InstanceId", Value: await instanceResponse.text() },
  ]
  const metrics = [
    { MetricName: "Healthy", Dimensions: dimensions, Value: Number(healthy), Unit: "Count" },
    {
      MetricName: "DiskFreeBytes",
      Dimensions: dimensions,
      Value: mounted ? free(mount) : 0,
      Unit: "Bytes",
    },
  ]
  run("aws", [
    "cloudwatch",
    "put-metric-data",
    "--region",
    bootstrap.region,
    "--namespace",
    bootstrap.namespace,
    "--metric-data",
    JSON.stringify(metrics),
  ])
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, service] = process.argv.slice(2)
  try {
    if (action === "prepare") prepare(service)
    else if (action === "probe") await probe()
    else throw new Error("usage: aztec-relay-host.mjs prepare SERVICE | probe")
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The host script failed")
    process.exitCode = 1
  }
}
