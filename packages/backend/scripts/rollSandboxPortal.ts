/**
 * Same-rollup sandbox deployment roll: portal A → portal B on a running chain.
 *
 * Adopts shared L1 (token / registry / factories) from the pinned entry of the live sandbox
 * manifest, deploys a fresh per-generation stack (portal, pool, l2Token, broadcaster), appends B
 * to `deployments[]`, snapshots A alone as sandbox.historic.json, registers the live mock enclave
 * on B, redeploys ClaimFPC, moves the sandbox pin to B, then replaces the running relayer with two
 * detached ones (historic: finalizes burns on A; current: sweeps into B). Does NOT restart
 * mock-oxide-tee (its keys stay registered on token A).
 *
 * Fund notes on A *before* this runs — fund-asserted / fund-sipa read the pinned tuple.
 *
 * Usage: pnpm oxide:sandbox:roll-portal [--no-relayers]
 */
import { execFileSync, spawn } from "child_process"
import { existsSync, mkdirSync, openSync, readFileSync } from "fs"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { CONTRACT_SERVICE_VERSION, SERVICE_PORTS } from "@obsidion/core/constants"
import dotenv from "dotenv"
import type { Address } from "viem"
import { extractSharedAddresses } from "./sharedAddresses.js"
import {
  DEFAULT_AZTEC_NODE_URL,
  DEFAULT_L1_RPC_URL,
  DEFAULT_MANIFEST_PATH,
  atomicWrite,
  deployLocalOxideSandbox,
  ensureSandboxResolver,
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
} from "./sandboxManifest.js"

const DEFAULT_HISTORIC_PATH = "config-service/generated/oxide/sandbox.historic.json"
const RELAYER_ENV_PATH = "oxide-relayer/.env.sandbox"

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
      manifestPath: { type: "string", default: DEFAULT_MANIFEST_PATH },
      historicPath: { type: "string", default: DEFAULT_HISTORIC_PATH },
      portal: { type: "string" },
      relayers: { type: "boolean", default: true },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(`Usage:
  pnpm oxide:sandbox:roll-portal [--portal <retiring portal>]

Deploys a new oxide portal stack on the running sandbox (same ERC20), appends it to
deployments[], writes sandbox.historic.json for a second relayer and moves the sandbox pin
(OXIDE_PORTAL in oxide-relayer/.env.sandbox) to the new portal.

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
  const retiringPortal = values.portal ?? sandboxPortal()
  const retiringTuple = sandboxTuple(live, retiringPortal)
  const retiring = selectDeployment(live, { portal: retiringPortal })

  console.log(
    `Rolling portal ${retiringTuple.portal} → new stack. Fund notes on A before this, or detection is a no-op.`,
  )

  atomicWrite(
    historicPath,
    `${JSON.stringify(
      sandboxManifest([{ ...retiring, portal: retiringTuple.portal }]),
      null,
      2,
    )}\n`,
  )
  console.log(`Wrote historic relayer manifest: ${historicPath}`)

  const adoptShared = extractSharedAddresses(live, retiringPortal)
  const outputs = await deployLocalOxideSandbox({ l1RpcUrl, aztecNodeUrl, adoptShared })

  const resolverGatewayUrl = str(retiring.resolverGatewayUrl)
  if (!resolverGatewayUrl) {
    throw new Error("the retiring sandbox deployment carries no resolverGatewayUrl")
  }
  await ensureSandboxResolver({
    l1RpcUrl,
    accountMetadataRegistry: outputs.accountMetadataRegistry as Address,
    pool: outputs.pool as Address,
    depositFeeStore: outputs.depositFeeStore as Address,
    resolverGatewayUrl,
    adoptingShared: true,
  })

  const rolledIn = sandboxDeployment(outputs, {
    label: nextSandboxLabel(live),
    enclaveUrl: retiringTuple.enclaveUrl,
    pcr0: retiringTuple.pcr0,
    chainId: str(retiring.chainId),
    gitSha: env("OXIDE_SANDBOX_GIT_SHA"),
    entryPoint: str(retiring.entryPoint),
    ensDomain: str(retiring.ensDomain),
    ensNode: str(retiring.ensNode),
    resolverGatewayUrl,
    accountServiceUrl: str(retiring.accountServiceUrl),
    fpcBeneficiary: str(retiring.fpcBeneficiary),
    fpcBeneficiarySalt: str(retiring.fpcBeneficiarySalt),
  })
  const rolled = upsertDeployment(live, rolledIn)
  sandboxTuple(rolled, rolledIn.portal)
  atomicWrite(manifestPath, `${JSON.stringify(rolled, null, 2)}\n`)
  atomicWrite(
    resolve(RELAYER_ENV_PATH),
    withDotenvValue(resolve(RELAYER_ENV_PATH), "OXIDE_PORTAL", rolledIn.portal),
  )
  console.log(`Wrote rolled sandbox manifest: ${manifestPath}`)
  console.log(`  current portal ${rolledIn.portal}`)
  console.log(
    `  historic portal ${retiringTuple.portal} (deployments[${rolled.deployments.length - 1}])`,
  )

  try {
    await registerSandboxEnclaveFromManifest(manifestPath, rolledIn.portal)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(
      `Skipping enclave registration on portal B (${message}). Withdrawals/migrate stall without ` +
        `--with-enclave. Do NOT restart mock-oxide-tee — that mints fresh keys and breaks exits on A.`,
    )
  }

  // The live ClaimFPC's immutable policy pins generation A's token/broadcaster. Re-walking the
  // declarative deploy rebinds assertedToken + ClaimFPC to the rolled current (config drift moves
  // the address; everything else no-ops). Non-fatal: sponsored rails on B stay down until it
  // succeeds. Nothing refuels the retired FPC on sandbox — it runs migration burns on its float.
  try {
    const backendDir = resolve(fileURLToPath(import.meta.url), "../..")
    const backendEnv = resolve(backendDir, ".env")
    const redeploy = () =>
      execFileSync("pnpm", ["run:deploy", "-n", "sandbox", "--version", CONTRACT_SERVICE_VERSION], {
        stdio: "inherit",
        cwd: backendDir,
        env: {
          ...(existsSync(backendEnv) ? dotenv.parse(readFileSync(backendEnv, "utf8")) : {}),
          GOOGLE_CLIENT_ID_SANDBOX: "local-sandbox-google-client-id",
          // The envelope pair makes the deploy emit its manifest slice — the profile's input.
          MANIFEST_SLICE_PATH: resolve(backendDir, ".deploy-state/sandbox/manifest-slice.json"),
          DEPLOY_SOURCE_COMMIT: execFileSync("git", ["rev-parse", "HEAD"], { cwd: backendDir })
            .toString()
            .trim(),
          ...process.env,
          OXIDE_PORTAL: rolledIn.portal,
        },
      })
    try {
      redeploy()
    } catch {
      // The deploy's OIDC seeding fetches public JWKs; one transient network failure must not
      // leave ClaimFPC pinned to the retired generation. Idempotent on-chain, so re-walk once.
      console.warn("run:deploy failed once — retrying")
      redeploy()
    }
    console.log(
      "ClaimFPC redeployed for portal B (pin printed above; hand it to oxide for the funder).",
    )
  } catch {
    console.warn(
      "ClaimFPC redeploy failed — sponsored calls on portal B will be rejected. Retry with: " +
        `cd packages/backend && OXIDE_PORTAL=${rolledIn.portal} pnpm run:deploy -n sandbox --version ${CONTRACT_SERVICE_VERSION}`,
    )
  }

  // The served profile pins the entry the deploy envelope names; regenerate it so the wallet boots
  // into B (profiles are read per request — no restart).
  execFileSync("pnpm", ["generate:sandbox"], {
    stdio: "inherit",
    cwd: resolve(fileURLToPath(import.meta.url), "../../config-service"),
  })

  const portOffset = Number(env("PORT_OFFSET", "0"))
  const configServiceUrl = `${env("OXIDE_SANDBOX_HOST_URL", "http://localhost")}:${
    SERVICE_PORTS.configService + portOffset
  }`
  if (values.relayers) {
    restartRelayers(configServiceUrl, { historic: retiringTuple.portal, current: rolledIn.portal })
  } else {
    console.log(`
Relayers not restarted (--no-relayers). Start them by hand:
  OXIDE_ENV_REGISTRY_URL=${configServiceUrl}/oxide/sandbox.historic.json OXIDE_PORTAL=${retiringTuple.portal} OXIDE_RELAYER_MODES=deposits,withdrawals ./oxide-relayer/run.sh
  OXIDE_ENV_REGISTRY_URL=${configServiceUrl}/oxide/sandbox.json OXIDE_PORTAL=${rolledIn.portal} OXIDE_RELAYER_MODES=deposits,withdrawals ./oxide-relayer/run.sh`)
  }
  console.log(`
Reload the web wallet in a fresh tab (a live tab caches the pre-roll FPC record; detection is boot-only).
Do not restart mock-oxide-tee. Do not re-run oxide:sandbox:deploy.`)
}

/** Kill the pre-roll relayer and start two detached: historic (finalizes burns on A) + current (sweeps into B). */
function restartRelayers(
  registryUrl: string,
  portals: { historic: string; current: string },
): void {
  const relayerDir = resolve(fileURLToPath(import.meta.url), "../../oxide-relayer")
  const logDir = env("SANDBOX_LOG_DIR", "/tmp/webwallet-sandbox-logs")
  mkdirSync(logDir, { recursive: true })
  try {
    execFileSync("pkill", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], { stdio: "ignore" })
  } catch {
    // nothing running
  }
  for (const [name, manifest, portal] of [
    ["historic", "sandbox.historic.json", portals.historic],
    ["current", "sandbox.json", portals.current],
  ]) {
    const log = openSync(resolve(logDir, `oxide-relayer.${name}.log`), "a")
    const child = spawn("./run.sh", [], {
      cwd: relayerDir,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        OXIDE_ENV_REGISTRY_URL: `${registryUrl}/oxide/${manifest}`,
        OXIDE_PORTAL: portal,
        OXIDE_RELAYER_MODES: "deposits,withdrawals",
      },
    })
    child.unref()
    console.log(
      `Started ${name} relayer (pid ${child.pid}, log ${logDir}/oxide-relayer.${name}.log)`,
    )
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
