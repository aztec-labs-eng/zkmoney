/**
 * Sandbox deployment roll: portal A → portal B on a running chain. B goes on AZTEC_NODE_URL's rollup;
 * on another rollup than A's, the profile keeps A's version, so the wallet still reads A through its
 * node, B gets its own NamePortal, and resolver-service and account-service restart onto B's
 * rollup.
 *
 * Adopts shared L1 (token / registry / accounts) from the pinned entry of the live sandbox
 * manifest, deploys a fresh per-generation stack (TeeRegistry, portal factory, portal, l2Token,
 * broadcaster, forwarding table, SIPA factories, FeePool and funders, resolver), appends B to
 * `deployments[]`, which moves the sandbox pin to B, snapshots A alone as sandbox.historic.json,
 * registers the live mock enclave on B's TeeRegistry and deploys B's ClaimFPC. Does NOT restart
 * mock-oxide-tee (its keys stay registered on A's TeeRegistry).
 *
 * A rollup has one RelayLedger, so on A's rollup B adopts aztec-relay's contracts and the running
 * relayer serves both. On another rollup B gets its own, and a second relayer starts beside A's.
 *
 * Fund notes on A *before* this runs — fund-asserted / fund-sipa read the pinned tuple. A's stack must
 * be deployed at the current oxide pin: its NamePortal and controller are adopted as is, and the
 * registry then resolves names to B's deposit SIPAs.
 *
 * B deploys on the old path (deployLocalOxideSandbox), not on the roots: Oxide's run_local_bridges
 * cannot yet adopt an earlier generation's shared contracts.
 *
 * Usage: pnpm oxide:sandbox:roll-portal [--no-relayers] [--source-node <A's node>]
 */
import { execFileSync, spawn } from "child_process"
import { existsSync, mkdirSync, openSync, readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { fileBootstrapClaimStore } from "@obsidion/l2-contracts-deployer/fpc"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { extractSharedAddresses } from "./sharedAddresses.js"
import {
  DEFAULT_AZTEC_NODE_URL,
  DEFAULT_L1_RPC_URL,
  anvilPublicClient,
  atomicWrite,
  deployLocalOxideSandbox,
  ensureResolverL2AccountDeployed,
  ensureSandboxResolver,
  fundRelayer,
  resolverDeploymentEnv,
  sandboxRelayerKey,
  type OxideSandboxOutputs,
  pcr0Bytes,
} from "./deploySandboxOxide.js"
import { registerSandboxEnclaveFromManifest } from "./registerSandboxEnclave.js"
import { selectDeployment } from "@obsidion/core/oxide"
import {
  nextSandboxLabel,
  readSandboxManifest,
  sandboxDeployment,
  sandboxManifest,
  sandboxPortal,
  sandboxTuple,
  upsertDeployment,
  type SandboxRelay,
} from "./sandboxManifest.js"
import { deploySandboxContracts } from "./deployContracts.js"
import { FEE_HISTORY_RPC_URL, envFile, relayerSandboxEnv } from "./sandboxEnvFiles.js"
import {
  CONFIG_SERVICE_DIR,
  RELAYER_DIR,
  RELAYER_ENV_PATH,
  RESOLVER_ENV_PATH,
  RESTART_SERVICES_SCRIPT,
  SANDBOX_DEPLOY_STATE_PATH,
  SANDBOX_ENV_ROOT,
  SANDBOX_ENVELOPE_PATH,
  SANDBOX_HISTORIC_MANIFEST_PATH,
  SANDBOX_MANIFEST_PATH,
} from "./sandboxPaths.js"

/** Anvil account #6, which sandbox-up also funds the resolver from. */
const RESOLVER_FUNDER_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"

function withDotenvValue(path: string, key: string, value: string): string {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n") : []
  const kept = lines.filter((l) => !l.startsWith(`${key}=`))
  return [...kept.filter((l, i) => l !== "" || i < kept.length - 1), `${key}=${value}`, ""].join(
    "\n",
  )
}

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

const str = (value: unknown): string => (typeof value === "string" ? value : "")

async function main(): Promise<void> {
  const { values } = parseArgs({
    // `--no-relayers` negates the `relayers` boolean.
    allowNegative: true,
    options: {
      "manifestPath": { type: "string", default: SANDBOX_MANIFEST_PATH },
      "historicPath": { type: "string", default: SANDBOX_HISTORIC_MANIFEST_PATH },
      "portal": { type: "string" },
      "source-node": { type: "string" },
      "relayers": { type: "boolean", default: true },
      "help": { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(`Usage:
  pnpm oxide:sandbox:roll-portal [--portal <retiring portal>] [--source-node <its node>]

Deploys a new oxide portal stack on the running sandbox (same ERC20), appends it to
deployments[], which moves the sandbox pin to the new portal, and writes the retiring
deployment alone to sandbox.historic.json.

The new stack goes on AZTEC_NODE_URL's rollup. When that is another rollup than the retiring
portal's (--source-node, default ${DEFAULT_AZTEC_NODE_URL}), the profile keeps the retiring
version beside the new one, and a relayer for the new rollup's ledger starts beside the
running one (--no-relayers prints its command instead).

Fund a private balance on portal A *before* rolling:
  pnpm oxide:sandbox:fund-sipa --sipa <addr> --amount <tokens>
Wait until Home shows the notes, then run this.`)
    return
  }

  const manifestPath = resolve(String(values.manifestPath))
  const historicPath = resolve(String(values.historicPath))
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)

  const live = readSandboxManifest(manifestPath)
  const retiringPortal = values.portal ?? sandboxPortal(process.env, manifestPath)
  const retiringTuple = sandboxTuple(live, retiringPortal)
  const retiring = selectDeployment(live, { portal: retiringPortal })
  const retiringDeployment = live.deployments.find((d) => d.label === retiring.label)!

  const rollupOf = async (url: string) =>
    String((await createAztecNodeClient(url).getNodeInfo()).rollupVersion)
  const crossRollup = (await rollupOf(aztecNodeUrl)) !== retiringTuple.rollupVersion
  const sourceNodeUrl =
    values["source-node"] ?? (crossRollup ? DEFAULT_AZTEC_NODE_URL : aztecNodeUrl)
  if ((await rollupOf(sourceNodeUrl)) !== retiringTuple.rollupVersion) {
    throw new Error(
      `${sourceNodeUrl} is not on portal ${retiringTuple.portal}'s rollup; pass its node as --source-node`,
    )
  }
  if (crossRollup) await assertNoPendingClaims()

  const target = crossRollup ? ` on ${aztecNodeUrl}` : ""
  console.log(
    `Rolling portal ${retiringTuple.portal} → new stack${target}. Fund notes on A before this, or detection is a no-op.`,
  )

  atomicWrite(
    historicPath,
    `${JSON.stringify(
      sandboxManifest([
        {
          ...retiringDeployment,
          bridges: retiringDeployment.bridges.filter(
            (bridge) => bridge.portal.toLowerCase() === retiringTuple.portal.toLowerCase(),
          ),
        },
      ]),
      null,
      2,
    )}\n`,
  )
  console.log(`Wrote historic manifest: ${historicPath}`)

  // A wallet scan starts at the deployment's block, so it is read before anything deploys.
  const deployedAtBlock = String(await anvilPublicClient(l1RpcUrl).getBlockNumber())
  const adoptShared = extractSharedAddresses(live, retiringPortal)
  // B's TeeRegistry admits the image the live enclave attests to. B is a DAI deployment: Sky savings
  // and the vaults stay on A's, whose bridges are bound to A's DAI portal.
  const outputs = await deployLocalOxideSandbox({
    l1RpcUrl,
    aztecNodeUrl,
    pcr0: pcr0Bytes(retiringTuple.pcr0),
    adoptShared,
    adoptRelay: crossRollup ? undefined : relayOf(retiringTuple),
    sky: false,
    vaults: [],
  })

  const resolverGatewayUrl = str(retiring.resolverGatewayUrl)
  if (!resolverGatewayUrl) {
    throw new Error("the retiring sandbox deployment carries no resolverGatewayUrl")
  }
  const resolverOperator = await ensureSandboxResolver({
    l1RpcUrl,
    accountMetadataRegistry: outputs.accountMetadataRegistry as Address,
    forwardingTable: outputs.forwardingTable as Address,
    resolverGatewayUrl,
    adoptingShared: true,
  })

  const rolledIn = sandboxDeployment(outputs, {
    label: nextSandboxLabel(live),
    deployedAtBlock,
    enclaveUrl: retiringTuple.enclaveUrl,
    pcr0: retiringTuple.pcr0,
    chainId: str(retiring.chainId),
    gitSha: env("OXIDE_SANDBOX_GIT_SHA"),
    entryPoint: str(retiring.entryPoint),
    ensDomain: str(retiring.ensDomain),
    ensNode: str(retiring.ensNode),
    resolverGatewayUrl,
    resolverOperator,
    accountServiceUrl: str(retiring.accountServiceUrl),
  })
  const rolled = upsertDeployment(live, rolledIn)
  const rolledPortal = rolledIn.bridges.at(-1)!.portal
  sandboxTuple(rolled, rolledPortal)
  atomicWrite(manifestPath, `${JSON.stringify(rolled, null, 2)}\n`)
  if (crossRollup) {
    // The env of the relayer of B's ledger. A's relayer keeps the env it started with.
    const relayerKey = sandboxRelayerKey(outputs.relay.relayLedger)
    await fundRelayer(l1RpcUrl, relayerKey)
    atomicWrite(
      RELAYER_ENV_PATH,
      envFile(
        relayerSandboxEnv({
          l1RpcUrl: FEE_HISTORY_RPC_URL,
          aztecNodeUrl,
          relay: outputs.relay,
          enclaveUrl: retiringTuple.enclaveUrl,
          relayerKey,
        }),
      ),
    )
  }
  console.log(`Wrote rolled sandbox manifest: ${manifestPath}`)
  console.log(`  current portal ${rolledPortal}`)
  console.log(
    `  historic portal ${retiringTuple.portal} (deployments[${rolled.deployments.length - 1}])`,
  )

  try {
    await registerSandboxEnclaveFromManifest(manifestPath, rolledPortal)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(
      `Skipping enclave registration on portal B (${message}). Withdrawals/migrate stall without ` +
        `--with-enclave. Do NOT restart mock-oxide-tee — that mints fresh keys and breaks exits on A.`,
    )
  }

  // ClaimFPC's config names a deployment's contracts, so B's ClaimFPC is another one than A's.
  // Re-walking the declarative deploy lands it at B's pin; everything else no-ops. Non-fatal:
  // sponsored rails on B stay down until it succeeds. Nothing refuels the retired FPC on sandbox —
  // it sponsors on its float.
  try {
    const redeploy = () =>
      deploySandboxContracts(["--version", CONTRACT_SERVICE_VERSION], {
        OXIDE_PORTAL: rolledPortal,
      })
    try {
      redeploy()
    } catch {
      // The deploy's OIDC seeding fetches public JWKs; one transient network failure must not
      // leave ClaimFPC pinned to the retired generation. Idempotent on-chain, so re-walk once.
      console.warn("contract deploy failed once — retrying")
      redeploy()
    }
    console.log(`ClaimFPC deployed for portal B at ${outputs.fpcBeneficiary}.`)
  } catch {
    console.warn(
      "ClaimFPC deploy failed — sponsored calls on portal B will be rejected. Retry with: " +
        `OXIDE_PORTAL=${rolledPortal} pnpm --dir packages/tooling/sandbox-env deploy:contracts --version ${CONTRACT_SERVICE_VERSION}`,
    )
  }

  // The served profile pins the entry the deploy envelope names; regenerate it so the wallet boots
  // into B (profiles are read per request — no restart).
  execFileSync(
    "pnpm",
    [
      "generate:sandbox",
      "--envelope",
      SANDBOX_ENVELOPE_PATH,
      ...(crossRollup ? ["--retire-previous"] : []),
    ],
    { stdio: "inherit", cwd: CONFIG_SERVICE_DIR },
  )

  if (crossRollup && values.relayers) {
    startRelayer()
  } else if (crossRollup) {
    console.log(`
The new rollup's relayer is not started (--no-relayers). Start it by hand:
  ./relayer/run.sh`)
  }
  if (crossRollup) {
    await moveResolver(outputs, aztecNodeUrl)
    execFileSync("bash", [RESTART_SERVICES_SCRIPT], { stdio: "inherit" })
  }
  console.log(`
Reload the web wallet in a fresh tab (a live tab caches the pre-roll FPC record; detection is boot-only).
Do not restart mock-oxide-tee. Do not re-run oxide:sandbox:deploy.`)
  if (crossRollup) {
    console.log(`Drive the new rollup's blocks: AZTEC_NODE_URL=${aztecNodeUrl} pnpm sandbox:drive-blocks
A later sandbox:up regenerates a one-version profile.`)
  }
}

/**
 * The deployer keys a pending bridge claim by its recipient, and the recipients have one address on
 * every rollup, so a claim the source rollup left would resume on the destination with a leaf index
 * that names nothing there. The PasswordFPC bootstrap keeps its own records, a pre-send marker
 * included, and refuses any made on another rollup.
 */
async function assertNoPendingClaims(): Promise<void> {
  const pending: string[] = []
  if (existsSync(SANDBOX_DEPLOY_STATE_PATH)) {
    const { pendingClaims = {} } = JSON.parse(readFileSync(SANDBOX_DEPLOY_STATE_PATH, "utf8"))
    pending.push(...Object.keys(pendingClaims))
  }
  // Throws on a file it cannot read rather than reading it as empty.
  const bootstrap = await fileBootstrapClaimStore(dirname(SANDBOX_DEPLOY_STATE_PATH)).all()
  pending.push(...bootstrap.map(({ address }) => `PasswordFPC bootstrap ${address}`))
  if (pending.length) {
    throw new Error(
      `The deployer holds unfinished bridge claims (${pending.join(", ")}) from the source ` +
        "rollup. Finish them first: " +
        `pnpm deploy:contracts --version ${CONTRACT_SERVICE_VERSION}`,
    )
  }
}

/** Points resolver-service at B: its broadcaster, executor and deposit tokens, and a funded L2 account. */
async function moveResolver(outputs: OxideSandboxOutputs, aztecNodeUrl: string): Promise<void> {
  for (const [key, value] of Object.entries(resolverDeploymentEnv(outputs, aztecNodeUrl))) {
    atomicWrite(RESOLVER_ENV_PATH, withDotenvValue(RESOLVER_ENV_PATH, key, value))
  }
  await ensureResolverL2AccountDeployed(aztecNodeUrl)
  execFileSync(
    "pnpm",
    [
      "oxide:sandbox:fund-resolver",
      "--aztecNodeUrl",
      aztecNodeUrl,
      "--l1PrivateKey",
      RESOLVER_FUNDER_KEY,
    ],
    { stdio: "inherit", cwd: SANDBOX_ENV_ROOT },
  )
}

/** aztec-relay's contracts as a deployment's manifest entry names them. */
function relayOf(tuple: OxideEnvTuple): SandboxRelay {
  const { relayLedger, relayVault, relayExecutor, oxideWithdrawer } = tuple
  if (!relayLedger || !relayVault || !relayExecutor || !oxideWithdrawer) {
    throw new Error(
      `the sandbox deployment of portal ${tuple.portal} names no relay contracts; redeploy the sandbox`,
    )
  }
  return { relayLedger, relayVault, relayExecutor, oxideWithdrawer }
}

/** Starts the relayer its .env.sandbox names, detached: the one of the new rollup's ledger. */
function startRelayer(): void {
  const logDir = env("SANDBOX_LOG_DIR", "/tmp/webwallet-sandbox-logs")
  mkdirSync(logDir, { recursive: true })
  const logPath = resolve(logDir, "relayer.rolled.log")
  const log = openSync(logPath, "a")
  const child = spawn("./run.sh", [], {
    cwd: RELAYER_DIR,
    detached: true,
    stdio: ["ignore", log, log],
  })
  child.unref()
  console.log(`Started the new rollup's relayer (pid ${child.pid}, log ${logPath})`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
