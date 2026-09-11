import { readFile } from "node:fs/promises"
import {
  deployAccountMetadataRegistry,
  NameRegistryAbi,
  readMetadataStateHash,
} from "@oxide/l1-contracts"
import { zeroHash, type Address, type Hex } from "viem"
import type { OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"

/** Governance fixture only. Wallet migration never submits these registry writes. */
export async function replaceMetadataRegistry(
  sandbox: OxideTokenSandbox,
  owner: Address,
  mode: "absent" | "legacy-layout",
) {
  const { relayerWallet: wallet, publicClient: client, l1Deployment: d } = sandbox.oxideStack
  const pointAt = async (address: Address) => {
    const hash = await wallet.writeContract({
      account: wallet.account!,
      chain: wallet.chain,
      address: d.nameRegistry,
      abi: NameRegistryAbi,
      functionName: "updateAccountMetadataRegistry",
      args: [address],
    })
    if ((await client.waitForTransactionReceipt({ hash })).status !== "success")
      throw new Error("Registry replacement failed")
  }
  let legacy: { address: Address; abi: any; value: Hex } | undefined
  if (mode === "legacy-layout") {
    // Use Oxide's actual different-layout fixture from its Solidity test build; no local port.
    const artifact = JSON.parse(
      await readFile(
        new URL(
          "../../../../vendor/oxide/l1-contracts/out/MetadataUpdate.t.sol/IncompatibleLegacyMetadata.json",
          import.meta.url,
        ),
        "utf8",
      ),
    )
    const hash = await wallet.deployContract({
      account: wallet.account!,
      chain: wallet.chain,
      abi: artifact.abi,
      bytecode: artifact.bytecode.object as Hex,
    })
    const address = (await client.waitForTransactionReceipt({ hash })).contractAddress!
    const value = "0x010203040506070809" as const
    const write = await wallet.writeContract({
      account: wallet.account!,
      chain: wallet.chain,
      address,
      abi: artifact.abi,
      functionName: "set",
      args: [owner, value],
    })
    await client.waitForTransactionReceipt({ hash: write })
    await pointAt(address)
    // The current controller genuinely cannot decode the legacy registry's compressed-key ABI.
    let rejected = false
    try {
      await readMetadataStateHash(client, d.registrationController!, owner)
    } catch {
      rejected = true
    }
    if (!rejected) throw new Error("Legacy fixture unexpectedly implements the destination schema")
    legacy = { address, abi: artifact.abi, value }
  }
  const destination = await deployAccountMetadataRegistry(wallet, client, d.nameRegistry)
  await pointAt(destination)
  d.accountMetadataRegistry = destination
  if ((await readMetadataStateHash(client, d.registrationController!, owner)) !== zeroHash) {
    throw new Error("Destination fixture must begin without a user record")
  }
  return async () => {
    if (
      legacy &&
      (await client.readContract({
        address: legacy.address,
        abi: legacy.abi,
        functionName: "compressedKeys",
        args: [owner],
      })) !== legacy.value
    ) {
      throw new Error("Migration changed the legacy record")
    }
  }
}
