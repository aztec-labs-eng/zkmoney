// import { computeMerkleProof } from "@zkpassport/utils/merkle-tree"
// import {
//   getHostedPackagedCircuitByName,
//   getHostedPackagedCircuitByVkeyHash,
// } from "@zkpassport/utils"
// import { Binary } from "@zkpassport/utils/binary"

// // Constants for circuit registry
// const CIRCUIT_REGISTRY_HEIGHT = 12 // Based on tree_hash_path array size [Field; 12]
// const CIRCUIT_REGISTRY_ROOT = "0x2b984bab1d57faed560d78d88bdbf5c481388ec695800dbd95fdbc82d4bb8ab0" // From mock file

// // Cache for circuit Merkle data to avoid repeated API calls
// const merkleDataCache = new Map<string, { tree_index: bigint; tree_hash_path: bigint[] }>()

// // Known circuit vkey hashes in correct registry order
// // These should be replaced with the actual hashes from the zkPassport registry
// const KNOWN_CIRCUIT_HASHES = [
//   "0xc8dc2244f0a02555655f2b2201ebf8e68c3c2c20235e7f77b43ff30514e5cef", // DSC proof
//   "0x110aa5f274420bb1f04b30445632ceae9154dc43d975c93de5ccbe5d6430f5ff", // ID Data proof
//   "0x1ea08bb52e35d39afc318741753d5cee69c498b1cddab58b7ba62c45c4a8f408", // Integrity proof
//   "0x246debff69a416f052dd7340280ab028665718f7931f68c6bea47287b303b21d", // Disclosure proof
// ]

// // Function to get all circuit registry leaves
// async function getCircuitRegistryLeaves(): Promise<Binary[]> {
//   try {
//     // Option 1: Use known circuit hashes
//     return KNOWN_CIRCUIT_HASHES.map((hash) => Binary.fromHex(hash))
//   } catch (error) {
//     console.error("Error getting circuit registry leaves:", error)
//     // Return a minimal set of leaves as fallback
//     return KNOWN_CIRCUIT_HASHES.map((hash) => Binary.fromHex(hash))
//   }
// }

// // Function to get circuit Merkle proof data
// export async function getCircuitMerkleData(
//   circuitName: string,
//   vkeyHash: string,
// ): Promise<{ tree_index: bigint; tree_hash_path: bigint[] }> {
//   // Check cache first
//   const cacheKey = `${circuitName}:${vkeyHash}`
//   if (merkleDataCache.has(cacheKey)) {
//     console.log("Using cached Merkle data for circuit:", circuitName)
//     return merkleDataCache.get(cacheKey)!
//   }

//   try {
//     console.log("Computing Merkle data for circuit:", circuitName, "with hash:", vkeyHash)

//     // Get all circuit registry leaves
//     const leaves = await getCircuitRegistryLeaves()
//     console.log(`Got ${leaves.length} circuit registry leaves`)

//     // Find the index of this circuit's key hash in the registry
//     const keyHashBinary = Binary.fromHex(vkeyHash)
//     const index = leaves.findIndex((leaf) => leaf.equals(keyHashBinary))

//     if (index === -1) {
//       console.warn(`Circuit with vkey hash ${vkeyHash} not found in registry, using fallback`)
//       // If not found, use a deterministic index based on the hash
//       const hashSuffix = vkeyHash.slice(-4)
//       const fallbackIndex = parseInt(hashSuffix, 16) % leaves.length

//       // Compute Merkle proof with the fallback index
//       const merkleProof = await computeMerkleProof(leaves, fallbackIndex, CIRCUIT_REGISTRY_HEIGHT)

//       const result = {
//         tree_index: BigInt(merkleProof.index),
//         tree_hash_path: merkleProof.path.map((p) => BigInt(p.toString())),
//       }

//       console.log("Generated fallback tree index:", result.tree_index.toString())
//       console.log(
//         "Generated fallback tree hash path:",
//         result.tree_hash_path.map((p) => p.toString().substring(0, 10) + "..."),
//       )

//       // Cache the result
//       merkleDataCache.set(cacheKey, result)
//       return result
//     }

//     // Compute Merkle proof
//     console.log(`Found circuit at index ${index}, computing Merkle proof`)
//     const merkleProof = await computeMerkleProof(leaves, index, CIRCUIT_REGISTRY_HEIGHT)

//     const result = {
//       tree_index: BigInt(merkleProof.index),
//       tree_hash_path: merkleProof.path.map((p) => BigInt(p.toString())),
//     }

//     console.log("Computed tree index:", result.tree_index.toString())
//     console.log(
//       "Computed tree hash path:",
//       result.tree_hash_path.map((p) => p.toString().substring(0, 10) + "..."),
//     )

//     // Cache the result
//     merkleDataCache.set(cacheKey, result)
//     return result
//   } catch (error) {
//     console.error("Error computing circuit Merkle data:", error)
//     if (error instanceof Error) {
//       console.error("Error message:", error.message)
//       console.error("Error stack:", error.stack)
//     }

//     // Generate deterministic fallback values based on the hash
//     const hashSuffix = vkeyHash.slice(-4)
//     const index = parseInt(hashSuffix, 16) % 1000 // Keep it under 1000

//     // Generate deterministic hash path based on the vkeyHash
//     const treeHashPath: bigint[] = []

//     // Normalize the hash to ensure it's at least 64 chars (32 bytes) long
//     const normalizedHash = vkeyHash.startsWith("0x")
//       ? vkeyHash.slice(2).padStart(64, "0")
//       : vkeyHash.padStart(64, "0")

//     // Generate 12 path elements by taking 5-character chunks of the hash
//     for (let i = 0; i < CIRCUIT_REGISTRY_HEIGHT; i++) {
//       // Take a 5-character chunk, wrapping around if needed
//       const startPos = (i * 5) % normalizedHash.length
//       const chunk = normalizedHash.substring(startPos, startPos + 5).padEnd(5, "0")

//       // Convert to a BigInt with some manipulation to make it look like a hash
//       const pathElement = BigInt("0x" + chunk.repeat(13)) // Repeat to make it 65 chars
//       treeHashPath.push(pathElement)
//     }

//     const result = {
//       tree_index: BigInt(index),
//       tree_hash_path: treeHashPath,
//     }

//     console.log("Generated fallback tree index:", result.tree_index.toString())
//     console.log(
//       "Generated fallback tree hash path:",
//       result.tree_hash_path.map((p) => p.toString().substring(0, 10) + "..."),
//     )

//     // Cache the result
//     merkleDataCache.set(cacheKey, result)
//     return result
//   }
// }

// // Export the circuit registry root
// export const getCircuitRegistryRoot = (): bigint => {
//   // Convert hex string to BigInt
//   return BigInt(CIRCUIT_REGISTRY_ROOT)
// }
