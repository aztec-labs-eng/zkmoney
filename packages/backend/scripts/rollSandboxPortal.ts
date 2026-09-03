/**
 * Same-rollup sandbox deployment roll: portal A → portal B on a running chain.
 *
 * Adopts shared L1 (token / registry / factories) from the live sandbox.json, deploys a fresh
 * per-generation stack (portal, pool, l2Token, broadcaster), pushes the retiring current into
 * history, snapshots A as sandbox.historic.json, registers the live mock enclave on B, redeploys
 * ClaimFPC, then replaces the running relayer with two detached ones (historic: finalizes burns on
 * A; current: sweeps into B). Does NOT restart mock-oxide-tee (its keys stay registered on token A).
 *
 * Fund notes on A *before* this runs — fund-asserted / fund-sipa read the live current tuple.
 *
 * Usage: pnpm oxide:sandbox:roll-portal [--no-relayers]
 */
import { execFileSync, spawn } from "child_process"
import { existsSync, mkdirSync, openSync, readFileSync } from "fs"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { CONTRACT_SERVICE_VERSION, SERVICE_PORTS } from "@obsidion/core/constants"
import type { Address } from "viem"
import { extractSharedAddresses } from "./sharedAddresses.js"
import {
  DEFAULT_AZTEC_NODE_URL,
  DEFAULT_L1_RPC_URL,
  DEFAULT_MANIFEST_PATH,
  DEFAULT_VERSION,
  atomicWrite,
  deployLocalOxideSandbox,
  ensureSandboxResolver,
  sandboxCurrentFromOutputs,
} from "./deploySandboxOxide.js"
import { registerSandboxEnclaveFromManifest } from "./registerSandboxEnclave.js"
import { manifestV4PathFor, sandboxV4FromV3 } from "./sandboxV4.js"

const DEFAULT_HISTORIC_PATH = "config-service/generated/oxide/sandbox.historic.json"

/** KEY=value lines of a dotenv file (the backend's .env holds ADMIN_SECRET_KEY for run:deploy). */
function dotenvLines(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => {
        const i = l.indexOf("=")
        return [
          l.slice(0, i).trim(),
          l
            .slice(i + 1)
            .trim()
            .replace(/^["']|["']$/g, ""),
        ]
      }),
  )
}

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    // `--no-relayers` negates the `relayers` boolean.
    allowNegative: true,
    options: {
      manifestPath: { type: "string", default: DEFAULT_MANIFEST_PATH },
      historicPath: { type: "string", default: DEFAULT_HISTORIC_PATH },
      version: { type: "string", default: env("OXIDE_SANDBOX_VERSION", DEFAULT_VERSION) },
      relayers: { type: "boolean", default: true },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(`Usage:
  pnpm oxide:sandbox:roll-portal

Deploys a new oxide portal stack on the running sandbox (same ERC20), moves the live current
into versions.<v>.history[], and writes sandbox.historic.json for a second relayer.

Fund a private balance on portal A *before* rolling:
  pnpm oxide:sandbox:fund-sipa --sipa <addr> --amount <tokens>
Wait until Home shows the notes, then run this.`)
    return
  }

  const version = String(values.version)
  const manifestPath = resolve(String(values.manifestPath))
  const historicPath = resolve(String(values.historicPath))
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)

  if (!existsSync(manifestPath)) {
    throw new Error(`No sandbox manifest at ${manifestPath} — start the sandbox first.`)
  }

  const live = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    schemaVersion?: string
    shared?: Record<string, unknown>
    versions?: Record<string, { current?: Record<string, unknown>; history?: unknown[] }>
  }
  const versionBlock = live.versions?.[version]
  const oldCurrent = versionBlock?.current
  if (
    !versionBlock ||
    !oldCurrent?.portal ||
    !oldCurrent.l2Token ||
    !oldCurrent.enclaveUrl ||
    !oldCurrent.pcr0
  ) {
    throw new Error(
      `sandbox.json versions.${version}.current is missing portal/l2Token/enclaveUrl/pcr0`,
    )
  }

  extractOxideEnvTuple(live, version)
  const oldHistory = Array.isArray(versionBlock.history) ? versionBlock.history : []

  console.log(
    `Rolling portal ${oldCurrent.portal} → new stack. Fund notes on A before this, or detection is a no-op.`,
  )

  atomicWrite(
    historicPath,
    `${JSON.stringify(
      {
        ...live,
        versions: {
          ...live.versions,
          [version]: { current: oldCurrent, history: [] },
        },
      },
      null,
      2,
    )}\n`,
  )
  console.log(`Wrote historic relayer manifest: ${historicPath}`)

  const adoptShared = extractSharedAddresses(live)
  const outputs = await deployLocalOxideSandbox({ l1RpcUrl, aztecNodeUrl, adoptShared })

  const resolverGatewayUrl = String(live.shared?.resolverGatewayUrl ?? "")
  if (!resolverGatewayUrl) {
    throw new Error("live sandbox.json shared.resolverGatewayUrl is missing")
  }
  await ensureSandboxResolver({
    l1RpcUrl,
    accountMetadataRegistry: outputs.accountMetadataRegistry as Address,
    pool: outputs.pool as Address,
    depositFeeStore: outputs.depositFeeStore as Address,
    resolverGatewayUrl,
    adoptingShared: true,
  })

  const newCurrent = sandboxCurrentFromOutputs(outputs, {
    version,
    enclaveUrl: String(oldCurrent.enclaveUrl),
    pcr0: String(oldCurrent.pcr0),
  })
  const rolled = {
    ...live,
    versions: {
      ...live.versions,
      [version]: {
        current: newCurrent,
        history: [...oldHistory, oldCurrent],
      },
    },
  }
  extractOxideEnvTuple(rolled, version)
  atomicWrite(manifestPath, `${JSON.stringify(rolled, null, 2)}\n`)
  atomicWrite(
    manifestV4PathFor(manifestPath),
    `${JSON.stringify(sandboxV4FromV3(rolled, version), null, 2)}\n`,
  )
  console.log(`Wrote rolled sandbox manifest: ${manifestPath}`)
  console.log(`  current portal ${newCurrent.portal}`)
  console.log(`  historic portal ${oldCurrent.portal} (history[${oldHistory.length}])`)

  try {
    await registerSandboxEnclaveFromManifest(manifestPath)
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
    const redeploy = () =>
      execFileSync("pnpm", ["run:deploy", "-n", "sandbox", "--version", CONTRACT_SERVICE_VERSION], {
        stdio: "inherit",
        cwd: backendDir,
        env: {
          ...dotenvLines(resolve(backendDir, ".env")),
          GOOGLE_CLIENT_ID_SANDBOX: "local-sandbox-google-client-id",
          // The envelope pair makes the deploy emit its manifest slice — the profile's input.
          MANIFEST_SLICE_PATH: resolve(backendDir, ".deploy-state/sandbox/manifest-slice.json"),
          DEPLOY_SOURCE_COMMIT: execFileSync("git", ["rev-parse", "HEAD"], { cwd: backendDir })
            .toString()
            .trim(),
          ...process.env,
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
        `cd packages/backend && pnpm run:deploy -n sandbox --version ${CONTRACT_SERVICE_VERSION}`,
    )
  }

  // The served profile pins the oxide entry it was generated against; config-service refuses to
  // serve a manifest whose `current` timestamp drifted from that pin. Regenerate so the roll is
  // visible through /oxide/sandbox.json at all (profiles are read per request — no restart).
  execFileSync("pnpm", ["generate:sandbox"], {
    stdio: "inherit",
    cwd: resolve(fileURLToPath(import.meta.url), "../../config-service"),
  })

  const portOffset = Number(env("PORT_OFFSET", "0"))
  const configServiceUrl = `${env("OXIDE_SANDBOX_HOST_URL", "http://localhost")}:${
    SERVICE_PORTS.configService + portOffset
  }`
  if (values.relayers) {
    restartRelayers(configServiceUrl)
  } else {
    console.log(`
Relayers not restarted (--no-relayers). Start them by hand:
  OXIDE_ENV_REGISTRY_URL=${configServiceUrl}/oxide/sandbox.historic.json OXIDE_RELAYER_MODES=deposits,withdrawals ./oxide-relayer/run.sh
  OXIDE_ENV_REGISTRY_URL=${configServiceUrl}/oxide/sandbox.json OXIDE_RELAYER_MODES=deposits,withdrawals ./oxide-relayer/run.sh`)
  }
  console.log(`
Reload the web wallet in a fresh tab (a live tab caches the pre-roll FPC record; detection is boot-only).
Do not restart mock-oxide-tee. Do not re-run oxide:sandbox:deploy.`)
}

/** Kill the pre-roll relayer and start two detached: historic (finalizes burns on A) + current (sweeps into B). */
function restartRelayers(registryUrl: string): void {
  const relayerDir = resolve(fileURLToPath(import.meta.url), "../../oxide-relayer")
  const logDir = env("SANDBOX_LOG_DIR", "/tmp/webwallet-sandbox-logs")
  mkdirSync(logDir, { recursive: true })
  try {
    execFileSync("pkill", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], { stdio: "ignore" })
  } catch {
    // nothing running
  }
  for (const [name, manifest] of [
    ["historic", "sandbox.historic.json"],
    ["current", "sandbox.json"],
  ]) {
    const log = openSync(resolve(logDir, `oxide-relayer.${name}.log`), "a")
    const child = spawn("./run.sh", [], {
      cwd: relayerDir,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        OXIDE_ENV_REGISTRY_URL: `${registryUrl}/oxide/${manifest}`,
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
