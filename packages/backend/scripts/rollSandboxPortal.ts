/**
 * Same-rollup sandbox deployment roll: portal A → portal B on a running chain.
 *
 * Adopts shared L1 (token / registry / factories) from the live sandbox.json, deploys a fresh
 * per-generation stack (portal, pool, l2Token, broadcaster), pushes the retiring current into
 * history, and snapshots A as sandbox.historic.json for a second relayer that still finalizes
 * burns on portal A. Does NOT restart mock-oxide-tee (its keys stay registered on token A).
 *
 * Fund notes on A *before* this runs — fund-asserted / fund-sipa read the live current tuple.
 *
 * Usage: pnpm oxide:sandbox:roll-portal
 */
import { execFileSync } from "child_process"
import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import type { Address } from "viem"
import { extractSharedAddresses } from "./sharedAddresses.js"
import {
  DEFAULT_AZTEC_NODE_URL,
  DEFAULT_L1_RPC_URL,
  DEFAULT_MANIFEST_PATH,
  DEFAULT_REGISTRY_PATH,
  DEFAULT_VERSION,
  atomicWrite,
  deployLocalOxideSandbox,
  ensureSandboxResolver,
  mergeRegistryFallback,
  sandboxCurrentFromOutputs,
} from "./deploySandboxOxide.js"
import { registerSandboxEnclaveFromManifest } from "./registerSandboxEnclave.js"

const DEFAULT_HISTORIC_PATH = "address-registry/sandbox.historic.json"

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      manifestPath: { type: "string", default: DEFAULT_MANIFEST_PATH },
      historicPath: { type: "string", default: DEFAULT_HISTORIC_PATH },
      registryPath: { type: "string", default: DEFAULT_REGISTRY_PATH },
      version: { type: "string", default: env("OXIDE_SANDBOX_VERSION", DEFAULT_VERSION) },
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
  const registryPath = resolve(String(values.registryPath))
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
    registry: outputs.registry as Address,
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
  console.log(`Wrote rolled sandbox manifest: ${manifestPath}`)
  console.log(`  current portal ${newCurrent.portal}`)
  console.log(`  historic portal ${oldCurrent.portal} (history[${oldHistory.length}])`)

  mergeRegistryFallback({
    registryPath,
    network: "sandbox",
    contractVersion: CONTRACT_SERVICE_VERSION,
    token: outputs.token,
    portal: outputs.portal,
    l2Token: outputs.l2Token,
  })

  try {
    await registerSandboxEnclaveFromManifest(manifestPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(
      `Skipping enclave registration on portal B (${message}). Withdrawals/migrate stall without ` +
        `--with-enclave. Do NOT restart mock-oxide-tee — that mints fresh keys and breaks exits on A.`,
    )
  }

  // The live ClaimFPC's immutable policy pins generation A's token/broadcaster; deploy a fresh
  // FPC bound to B (config drift retires A's record and moves the address via the config-derived
  // sandbox salt). Non-fatal: the wallet's sponsored rails on B stay down until this succeeds.
  // Nothing refuels the retired FPC on sandbox — it runs migration burns on its original float.
  try {
    execFileSync("pnpm", ["sandbox:deploy-claim-fpc"], {
      stdio: "inherit",
      cwd: resolve(fileURLToPath(import.meta.url), "../.."),
    })
    console.log("ClaimFPC redeployed for portal B (pin printed above; hand it to oxide for the funder).")
  } catch {
    console.warn(
      "ClaimFPC redeploy failed — sponsored calls on portal B will be rejected. Retry with: " +
        "cd packages/backend && pnpm sandbox:deploy-claim-fpc",
    )
  }

  const portOffset = Number(env("PORT_OFFSET", "0"))
  const registryUrl = `${env("OXIDE_SANDBOX_HOST_URL", "http://localhost")}:${8082 + portOffset}`
  console.log(`
Next:
  1. Start a historic relayer (finalizes burns on portal A):
       OXIDE_ENV_REGISTRY_URL=${registryUrl}/oxide/sandbox.historic.json \\
       OXIDE_RELAYER_MODES=deposits,withdrawals \\
       ./oxide-relayer/run.sh
  2. Restart the current relayer (sweeps SIPAs into portal B):
       OXIDE_ENV_REGISTRY_URL=${registryUrl}/oxide/sandbox.json \\
       OXIDE_RELAYER_MODES=deposits,withdrawals \\
       ./oxide-relayer/run.sh
  3. Reload the web wallet (fresh tab — a live tab caches the pre-roll FPC record). Detection is boot-only.

Do not restart mock-oxide-tee. Do not re-run oxide:sandbox:deploy.`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
