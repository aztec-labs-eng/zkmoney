import { deployAccountMetadataRegistry } from "@obsidion/l1-contracts/deploy/index.js"
import { NameRegistryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { readMetadataStateHash } from "@obsidion/l1-contracts/registration_controller.js"
import { zeroHash, type Address } from "viem"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"

/** Governance installs an empty destination registry. Wallet migration never submits this write. */
export async function replaceMetadataRegistry(sandbox: OxideTokenSandbox, owner: Address) {
  const { relayerWallet: wallet, publicClient: client, l1Deployment: d } = sandbox.oxideStack
  const registry = await deployAccountMetadataRegistry(wallet, client, d.nameRegistry)
  const hash = await wallet.writeContract({
    account: wallet.account!,
    chain: wallet.chain,
    address: d.nameRegistry,
    abi: NameRegistryAbi,
    functionName: "updateAccountMetadataRegistry",
    args: [registry],
  })
  if ((await client.waitForTransactionReceipt({ hash })).status !== "success")
    throw new Error("Registry replacement failed")
  d.accountMetadataRegistry = registry
  if ((await readMetadataStateHash(client, d.registrationController!, owner)) !== zeroHash)
    throw new Error("The destination registry must begin without a user record")
}
