import { AztecNode } from "@aztec/aztec.js"
import {
  decodeRegisterContracts,
  SerializedRegisterContract,
} from "@shieldswap/wallet-sdk/internal"
import { PXE } from "@aztec/aztec.js"
import { computeArtifactHash, getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { assert } from "ts-essentials"

export async function registerContracts(
  aztecNode: AztecNode,
  pxe: PXE,
  serialized: SerializedRegisterContract[],
) {
  const contracts = await Promise.all(
    (
      await decodeRegisterContracts(serialized)
    ).map(async (c) => {
      const instance = c.instance ?? (await aztecNode.getContract(c.address))
      if (!instance) {
        // fails the whole RPC call if instance not found
        throw new Error(`no contract instance found for ${c.address}`)
      }

      const artifact =
        c.artifact ??
        // TODO: try to fetch artifact from aztecscan or a similar service
        (await pxe.getContractClassMetadata(instance.currentContractClassId, true)).artifact
      if (!artifact) {
        // fails the whole RPC call if artifact not found
        throw new Error(`no contract artifact found for ${c.address}`)
      }

      // NECESSARY?
      if (!artifact.nonDispatchPublicFunctions) {
        artifact.nonDispatchPublicFunctions = []
      }

      return {
        instance: {
          ...instance,
          address: c.address,
        },
        artifact,
      }
    }),
  )
  for (let i = 0; i < contracts.length; i++) {
    const contractMetadata = await pxe.getContractMetadata(contracts[i].instance.address)

    // if the contract is already registered, skip
    console.log("contractMetadata: ", contractMetadata)
    if (contractMetadata && contractMetadata.contractInstance) {
      console.log("contractMetadata: ", contractMetadata)
      continue
    }

    const contract = contracts[i]
    const serializedContract = serialized[i]
    const computedArtifactHash = await computeArtifactHash(contract.artifact)

    // If we have a URL-based artifact, validate the hash
    if (serializedContract.artifact?.type === "url" && serializedContract.artifact.url) {
      const fetchedArtifactHash = extractHashFromUrl(serializedContract.artifact.url)

      // Handle both with and without 0x prefix for comparison
      const normalizedComputedHash = computedArtifactHash.toString().startsWith("0x")
        ? computedArtifactHash.toString().substring(2).toLowerCase()
        : computedArtifactHash.toString().toLowerCase()

      const normalizedFetchedHash = fetchedArtifactHash?.startsWith("0x")
        ? fetchedArtifactHash.substring(2).toLowerCase()
        : fetchedArtifactHash?.toLowerCase()

      assert(
        normalizedFetchedHash === normalizedComputedHash,
        `Artifact hash mismatch: URL contains ${fetchedArtifactHash}, but computed hash is ${computedArtifactHash}`,
      )
    }

    const contractClass = await getContractClassFromArtifact(contract.artifact)

    // check if the give artifact corresponds to the given contract class in the instance
    assert(
      contractClass.id.toString() === contract.instance.currentContractClassId.toString(),
      "Contract class ID mismatch",
    )

    await pxe.registerContract(contract)
  }
}

// Helper function to extract hash from URL
function extractHashFromUrl(url: string): string | null {
  const parts = url.split("/")
  const lastPart = parts[parts.length - 1]

  // Check if the hash starts with 0x or 0x0x and return the properly formatted version
  if (lastPart.startsWith("0x0x")) {
    return lastPart.substring(2) // Remove the first '0x' prefix
  } else if (lastPart.startsWith("0x")) {
    return lastPart
  }

  return lastPart // Return as is if no prefix
}
