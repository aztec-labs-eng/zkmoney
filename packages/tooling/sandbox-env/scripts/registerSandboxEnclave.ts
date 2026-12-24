import { resolve } from "path"
import { fileURLToPath } from "url"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { TeeRegistryContract } from "@oxide/l1-contracts/tee_registry.js"
import { foundry } from "viem/chains"
import type { Hex } from "viem"
import { registerLiveEnclave } from "./lib/oxideTeeRegistration.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
// Any funded anvil key: registration is permissionless.
const DEFAULT_REGISTRANT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

/** Register the live mock enclave on the TeeRegistry of the pinned deployment's portal. */
export async function registerSandboxEnclaveFromManifest(
  manifestPath?: string,
  portalPin?: string,
): Promise<void> {
  const resolvedPath = resolve(
    manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", SANDBOX_MANIFEST_PATH),
  )
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const registrantKey = env("L1_PRIVATE_KEY", DEFAULT_REGISTRANT_KEY) as Hex

  const current = sandboxTuple(
    readSandboxManifest(resolvedPath),
    portalPin ?? sandboxPortal(process.env, resolvedPath),
  )

  const l1Client = createExtendedL1Client([l1RpcUrl], registrantKey, foundry)
  const portal = new OxidePortalContract(l1Client, current.portal as Hex)
  const teeRegistry = new TeeRegistryContract(l1Client, await portal.getTeeRegistry())

  const node = createAztecNodeClient(aztecNodeUrl)
  console.log(
    `Registering enclave at ${current.enclaveUrl} on TeeRegistry ${teeRegistry.address} ` +
      `(portal ${current.portal})...`,
  )
  await registerLiveEnclave({
    enclaveUrl: current.enclaveUrl,
    teeRegistry,
    l1Client,
    node,
  })
  console.log("Enclave registered.")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  registerSandboxEnclaveFromManifest().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
