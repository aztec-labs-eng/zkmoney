import { resolve } from "path"
import { fileURLToPath } from "url"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"
import { OxidePortalContract, TeeRegistryContract } from "@oxide/l1-contracts"
import { foundry } from "viem/chains"
import type { Hex } from "viem"
import { registerLiveEnclave } from "./lib/oxideTeeRegistration.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
// Any funded anvil key: registration is permissionless.
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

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
  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex

  const current = sandboxTuple(readSandboxManifest(resolvedPath), portalPin ?? sandboxPortal())

  const l1Client = createExtendedL1Client([l1RpcUrl], relayerKey, foundry)
  const portal = new OxidePortalContract(l1Client, current.portal as Hex)
  const teeRegistry = new TeeRegistryContract(l1Client, await portal.getTeeRegistry())

  const node = createAztecNodeClient(aztecNodeUrl)
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletTestClass.create(node, {
    dataDirectory: `pxe-oxide-register-${Date.now()}`,
    proverEnabled: nodeInfo.realProofs,
  })
  try {
    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
          accountData.type,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress)
      }),
    )
    await wallet.setAccounts(accounts)
    await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await wallet.pxe.registerContract(await getSponsoredFPCInstance())
    console.log(
      `Registering enclave at ${current.enclaveUrl} on TeeRegistry ${teeRegistry.address} ` +
        `(portal ${current.portal})...`,
    )
    await registerLiveEnclave({
      enclaveUrl: current.enclaveUrl,
      teeRegistry,
      l1Client,
      wallet,
      account: accounts[0],
      paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe),
    })
    console.log("Enclave registered.")
  } finally {
    await wallet.stop()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  registerSandboxEnclaveFromManifest().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
