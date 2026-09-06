import { resolve } from "path"
import { fileURLToPath } from "url"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { OxideTokenContract, getHardcodedArtifact } from "@obsidion/contracts"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { foundry } from "viem/chains"
import type { Address, Hex } from "viem"
import { registerLiveEnclave } from "./lib/oxideTeeRegistration.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"

const DEFAULT_MANIFEST_PATH = "config-service/generated/oxide/sandbox.json"
const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
// Same portal-owner key deploySandboxOxide.ts uses (the deployer is the portal owner).
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

/** Register the live mock enclave against the pinned deployment's portal + l2Token. */
export async function registerSandboxEnclaveFromManifest(
  manifestPath?: string,
  portalPin?: string,
): Promise<void> {
  const resolvedPath = resolve(
    manifestPath ?? env("OXIDE_SANDBOX_MANIFEST_PATH", DEFAULT_MANIFEST_PATH),
  )
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex

  const current = sandboxTuple(readSandboxManifest(resolvedPath), portalPin ?? sandboxPortal())

  const l1Client = createExtendedL1Client([l1RpcUrl], relayerKey, foundry)
  const portal = new OxidePortalContract(l1Client, current.portal as Hex)
  const nitroValidator = current.nitroValidator as Address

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
    const from = accounts[0]
    const paymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  const l2TokenArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const l2Token = OxideTokenContract.at(AztecAddress.fromStringUnsafe(current.l2Token), l2TokenArtifact, wallet)

    console.log(`Registering enclave at ${current.enclaveUrl} against portal ${current.portal}...`)
    await registerLiveEnclave({
      enclaveUrl: current.enclaveUrl,
      portal,
      nitroValidator,
      l1Client,
      node,
      wallet,
      paymentMethod,
      l2Token,
      l2Sender: from.getAddress(),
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
