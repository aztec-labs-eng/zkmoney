import { AztecNode } from "@aztec/stdlib/interfaces/client"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { decodeRegisterContracts, SerializedRegisterContract } from "@nemi-fi/wallet-sdk/internal"
import { PXE } from "@aztec/pxe/client/lazy"
import { computeArtifactHash, getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { assert } from "ts-essentials"

export async function registerContracts(
  aztecNode: AztecNode,
  pxePromise: Promise<PXE> | PXE,
  // serialized: SerializedRegisterContract[],
  serialized: any[],
) {
  console.log("registering contracts...")

  const pxe = pxePromise instanceof Promise ? await pxePromise : pxePromise

  // if the contract instance and artifact is already registered, rm it from the list
  for (const serializedContract of serialized) {
    const contractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(serializedContract.address),
    )
    // if the contract is already registered, skip
    if (contractMetadata && contractMetadata.contractInstance) {
      const classMetadata = await pxe.getContractClassMetadata(
        contractMetadata.contractInstance.currentContractClassId,
        true,
      )
      if (classMetadata.artifact) {
        console.log("skipping contract: ", serializedContract.address.slice(0, 8))
        serialized = serialized.filter((s) => s.address !== serializedContract.address)
      }
    }
  }

  if (serialized.length === 0) {
    console.log("no contracts to register")
    return
  }

  // const deserialized = await decodeRegisterContracts(serialized)
  // console.log("deserialized")

  // const contracts = await Promise.all(
  //   deserialized.map(async (c) => {
  //     const instance = c.instance ?? (await aztecNode.getContract(c.address))
  //     if (!instance) {
  //       // fails the whole RPC call if instance not found
  //       throw new Error(`no contract instance found for ${c.address}`)
  //     }

  //     const artifact =
  //       c.artifact ??
  //       // TODO: try to fetch artifact from aztecscan or a similar service
  //       (await pxe.getContractClassMetadata(instance.currentContractClassId, true)).artifact
  //     if (!artifact) {
  //       // fails the whole RPC call if artifact not found
  //       throw new Error(`no contract artifact found for ${c.address}`)
  //     }

  //     // NECESSARY?
  //     if (!artifact.nonDispatchPublicFunctions) {
  //       artifact.nonDispatchPublicFunctions = []
  //     }

  //     return {
  //       instance: {
  //         ...instance,
  //         address: c.address,
  //       },
  //       artifact,
  //     }
  //   }),
  // )

  // console.log("contracts: ", contracts)
  // for (let i = 0; i < contracts.length; i++) {
  //   const contract = contracts[i]
  //   const serializedContract = serialized[i]
  //   const computedArtifactHash = await computeArtifactHash(contract.artifact)
  //   console.log("computedArtifactHash: ", computedArtifactHash.toString())

  //   // If we have a URL-based artifact, validate the hash
  //   if (serializedContract.artifact?.type === "url" && serializedContract.artifact.url) {
  //     const fetchedArtifactHash = extractHashFromUrl(serializedContract.artifact.url)
  //     console.log("fetchedArtifactHash: ", fetchedArtifactHash)

  //     // Handle both with and without 0x prefix for comparison
  //     const normalizedComputedHash = computedArtifactHash.toString().startsWith("0x")
  //       ? computedArtifactHash.toString().substring(2).toLowerCase()
  //       : computedArtifactHash.toString().toLowerCase()

  //     const normalizedFetchedHash = fetchedArtifactHash?.startsWith("0x")
  //       ? fetchedArtifactHash.substring(2).toLowerCase()
  //       : fetchedArtifactHash?.toLowerCase()

  //     assert(
  //       normalizedFetchedHash === normalizedComputedHash,
  //       `Artifact hash mismatch: URL contains ${fetchedArtifactHash}, but computed hash is ${computedArtifactHash}`,
  //     )
  //   }

  //   console.log("calling getContractClassFromArtifact...")
  //   const contractClass = await getContractClassFromArtifact(contract.artifact)
  //   console.log("contractClass requested: ", contractClass.id.toString())
  //   console.log("contractClass contract.instance: ", contract.instance)
  //   console.log("contractClass fetched: ", contract.instance.currentContractClassId.toString())
  //   console.log("contractClass fetched: ", contract.instance.originalContractClassId.toString())

  //   // check if the give artifact corresponds to the given contract class in the instance
  //   assert(
  //     contractClass.id.toString() === contract.instance.currentContractClassId.toString(),
  //     "Contract class ID mismatch",
  //   )

  //   console.log("registering contract with artifact: ", contract.artifact)
  //   await pxe.registerContract(contract)
  // }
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
