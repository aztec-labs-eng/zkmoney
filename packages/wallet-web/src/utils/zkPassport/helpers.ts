import { poseidon2Hash } from "@zkpassport/poseidon2"
import { formatProof } from "node_modules/viem/_types/utils/formatters/proof"
import {
  type DisclosableIDCredential,
  type IDCredential,
  type IDCredentialConfig,
  type IDCredentialValue,
  type NumericalIDCredential,
  type ProofResult,
  type QueryResult,
  type CountryName,
  type JsonRpcRequest,
  getProofData,
  getCommitmentFromDSCProof,
  getCommitmentInFromIDDataProof,
  getCommitmentOutFromIDDataProof,
  getNullifierFromDisclosureProof,
  getCommitmentInFromIntegrityProof,
  getCommitmentOutFromIntegrityProof,
  getCommitmentInFromDisclosureProof,
  getMerkleRootFromDSCProof,
  getCurrentDateFromIntegrityProof,
  getHostedPackagedCircuitByName,
  getHostedPackagedCircuitByVkeyHash,
} from "@zkpassport/utils"
import { string } from "zod"
import { getCircuitMerkleData, getCircuitRegistryRoot } from "./merkleHelpers"

// Format current date as YYYYMMDD
function formatCurrentDate(): string {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  console.log("Formatted date:", `${year}${month}${day}`)
  return `${year}${month}${day}`
}

// Calculate service scope hash
function calculateServiceScope(domain: string): bigint {
  // Convert domain to byte array
  const encoder = new TextEncoder()
  const bytes = encoder.encode(domain)

  // Convert bytes to field elements
  const fields = Array.from(bytes).map((b) => BigInt(b))

  // Hash with Poseidon2
  return poseidon2Hash(fields)
}

// Helper function to check if a string is likely base64 encoded
function isLikelyBase64(str: string): boolean {
  // Base64 strings should only contain these characters
  const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/

  // Check if the string matches the base64 pattern and has a reasonable length
  // (base64 encoding increases size by ~33% compared to binary)
  return (
    typeof str === "string" &&
    str.length > 20 && // Arbitrary minimum length to avoid false positives
    base64Regex.test(str) &&
    str.length % 4 === 0 // Base64 strings are always a multiple of 4 in length
  )
}

// Helper function to decode base64-encoded verification keys
function decodeBase64VerificationKey(base64Str: string): bigint[] {
  console.log("Attempting to decode base64-encoded verification key")

  try {
    // Decode the base64 string to a buffer
    const buffer = Buffer.from(base64Str, "base64")
    console.log("Decoded buffer length:", buffer.length)

    // First approach: Try to parse as JSON
    try {
      const jsonStr = buffer.toString("utf-8")
      // Check if it looks like JSON
      if (jsonStr.startsWith("[") || jsonStr.startsWith("{")) {
        console.log("Attempting to parse as JSON")
        const jsonData = JSON.parse(jsonStr)

        if (Array.isArray(jsonData)) {
          console.log("Successfully parsed as JSON array with", jsonData.length, "elements")
          // Convert array elements to BigInt
          const result = jsonData.map((item) => safeBigIntConversion(String(item)))

          // Log some sample values
          if (result.length > 0) {
            console.log(
              "Sample values:",
              result.slice(0, 3).map((n) => n.toString()),
            )
          }

          // Ensure we have exactly 128 elements
          if (result.length < 128) {
            console.log(`Padding array from ${result.length} to 128 elements`)
            return [...result, ...Array(128 - result.length).fill(BigInt(0))]
          } else if (result.length > 128) {
            console.log(`Truncating array from ${result.length} to 128 elements`)
            return result.slice(0, 128)
          }

          return result
        }
      }
    } catch (jsonError) {
      console.log("Not valid JSON, trying other approaches")
    }

    // Second approach: Try to interpret as a binary field element array
    // For BN254 curve, field elements are typically 32 bytes each
    if (buffer.length % 32 === 0) {
      console.log("Buffer length is a multiple of 32, parsing as 32-byte field elements")
      const numElements = Math.min(buffer.length / 32, 128)
      const result: bigint[] = []

      for (let i = 0; i < numElements; i++) {
        const fieldBytes = buffer.slice(i * 32, (i + 1) * 32)
        // Convert bytes to BigInt (assuming big-endian format)
        result.push(BigInt(`0x${fieldBytes.toString("hex")}`))
      }

      // Log some sample values
      if (result.length > 0) {
        console.log(
          "Sample values:",
          result.slice(0, 3).map((n) => n.toString()),
        )
      }

      // Ensure we have exactly 128 elements
      if (result.length < 128) {
        console.log(`Padding array from ${result.length} to 128 elements`)
        return [...result, ...Array(128 - result.length).fill(BigInt(0))]
      }

      return result
    }

    // Third approach: Try to interpret as a hex string
    try {
      const hexStr = buffer.toString("hex")
      console.log("Interpreting as hex string, length:", hexStr.length)

      // If the hex string is very long, divide it into 64-char chunks (32 bytes)
      // Each chunk represents one field element
      const chunkSize = Math.max(2, Math.floor(hexStr.length / 128))
      console.log(`Using chunk size of ${chunkSize} characters`)

      const result: bigint[] = []
      for (let i = 0; i < 128 && i * chunkSize < hexStr.length; i++) {
        const chunk = hexStr.slice(i * chunkSize, (i + 1) * chunkSize)
        if (chunk.length > 0) {
          result.push(BigInt(`0x${chunk}`))
        } else {
          result.push(BigInt(0))
        }
      }

      // Log some sample values
      if (result.length > 0) {
        console.log(
          "Sample values:",
          result.slice(0, 3).map((n) => n.toString()),
        )
      }

      // Ensure we have exactly 128 elements
      if (result.length < 128) {
        console.log(`Padding array from ${result.length} to 128 elements`)
        return [...result, ...Array(128 - result.length).fill(BigInt(0))]
      }

      return result
    } catch (hexError) {
      console.error("Error interpreting as hex string:", hexError)
    }

    // Fourth approach: Try to interpret as a comma-separated string
    try {
      const str = buffer.toString("utf-8")
      if (str.includes(",")) {
        console.log("Interpreting as comma-separated string")
        const values = str.split(",").map((item) => safeBigIntConversion(item.trim()))

        // Log some sample values
        if (values.length > 0) {
          console.log(
            "Sample values:",
            values.slice(0, 3).map((n) => n.toString()),
          )
        }

        // Ensure we have exactly 128 elements
        if (values.length < 128) {
          console.log(`Padding array from ${values.length} to 128 elements`)
          return [...values, ...Array(128 - values.length).fill(BigInt(0))]
        } else if (values.length > 128) {
          console.log(`Truncating array from ${values.length} to 128 elements`)
          return values.slice(0, 128)
        }

        return values
      }
    } catch (csvError) {
      console.error("Error interpreting as comma-separated string:", csvError)
    }

    // If all approaches fail, use a fallback
    console.warn("All decoding approaches failed, using fallback")
    return Array(128).fill(BigInt(0))
  } catch (error) {
    console.error("Error decoding base64 verification key:", error)
    return Array(128).fill(BigInt(0))
  }
}

// Get verification key for a circuit using name and hash
async function getCircuitVerificationKey(proofResult: ProofResult): Promise<bigint[]> {
  try {
    console.log("Getting verification key for proof:", {
      name: proofResult.name,
      vkeyHash: proofResult.vkeyHash,
      version: proofResult.version,
    })

    if (!proofResult.name || !proofResult.vkeyHash || !proofResult.version) {
      throw new Error("Missing required proof information (name, vkeyHash, or version)")
    }

    // Fetch the packaged circuit data using vkeyHash
    console.log("Fetching packaged circuit with vkeyHash:", proofResult.vkeyHash)

    try {
      const packagedCircuit = await getHostedPackagedCircuitByVkeyHash(proofResult.vkeyHash)
      console.log("Packaged circuit result:", packagedCircuit ? "Found" : "Not found")

      if (packagedCircuit && packagedCircuit.vkey) {
        console.log("Successfully retrieved verification key")

        // Log the type and a sample of the vkey to help with debugging
        if (typeof packagedCircuit.vkey === "string") {
          console.log("vkey is a string of length:", packagedCircuit.vkey.length)
          console.log("vkey sample:", packagedCircuit.vkey.substring(0, 50) + "...")

          if (isLikelyBase64(packagedCircuit.vkey)) {
            console.log("vkey appears to be base64 encoded")
          }
        } else if (Array.isArray(packagedCircuit.vkey)) {
          // Use type assertion to avoid linter errors
          const vkeyArray = packagedCircuit.vkey as any[]
          console.log("vkey is an array of length:", vkeyArray.length)
          if (vkeyArray.length > 0) {
            console.log("First few elements:", vkeyArray.slice(0, 3).map(String))
          }
        }

        return parseVerificationKey(packagedCircuit.vkey)
      }
    } catch (fetchError) {
      console.error("Error fetching circuit by vkeyHash:", fetchError)
      console.log("Will try alternative method")
    }

    // Try alternative method as fallback
    console.log("Trying fallback method with name and version")
    try {
      const fallbackCircuit = await getHostedPackagedCircuitByName(
        proofResult.version,
        proofResult.name,
      )
      console.log("Packaged circuit:", fallbackCircuit ? "Found" : "Not found")

      if (fallbackCircuit && fallbackCircuit.vkey) {
        console.log("Fallback method succeeded")

        // Log the type and a sample of the vkey to help with debugging
        if (typeof fallbackCircuit.vkey === "string") {
          console.log("vkey is a string of length:", fallbackCircuit.vkey.length)
          console.log("vkey sample:", fallbackCircuit.vkey.substring(0, 50) + "...")

          if (isLikelyBase64(fallbackCircuit.vkey)) {
            console.log("vkey appears to be base64 encoded")
          }
        } else if (Array.isArray(fallbackCircuit.vkey)) {
          // Use type assertion to avoid linter errors
          const vkeyArray = fallbackCircuit.vkey as any[]
          console.log("vkey is an array of length:", vkeyArray.length)
          if (vkeyArray.length > 0) {
            console.log("First few elements:", vkeyArray.slice(0, 3).map(String))
          }
        }

        return parseVerificationKey(fallbackCircuit.vkey)
      }
    } catch (fallbackError) {
      console.error("Error fetching circuit by name:", fallbackError)
    }

    // If we get here, both methods failed
    console.error(`Unable to fetch verification key for circuit: ${proofResult.name}`)
    // Return a placeholder array of 128 elements
    console.warn("Using fallback empty array for verification key")
    return Array(128).fill(BigInt(0))
  } catch (error) {
    console.error("Error in getCircuitVerificationKey:", error)
    if (error instanceof Error) {
      console.error("Error message:", error.message)
      console.error("Error stack:", error.stack)
    }
    // Return a placeholder array of 128 elements
    console.warn("Using fallback empty array for verification key")
    return Array(128).fill(BigInt(0))
  }
}

// Parse verification key from various formats into an array of 128 BigInts
function parseVerificationKey(vkey: any): bigint[] {
  try {
    console.log("Parsing verification key of type:", typeof vkey)

    // If vkey is already an array
    if (Array.isArray(vkey)) {
      console.log("vkey is already an array with", vkey.length, "elements")

      // Convert each element to BigInt
      const result = vkey.map((item) => {
        if (typeof item === "string") {
          return safeBigIntConversion(item)
        } else {
          return BigInt(String(item))
        }
      })

      // Ensure we have exactly 128 elements
      if (result.length < 128) {
        console.warn(`vkey has only ${result.length} elements, padding to 128`)
        return [...result, ...Array(128 - result.length).fill(BigInt(0))]
      } else if (result.length > 128) {
        console.warn(`vkey has ${result.length} elements, truncating to 128`)
        return result.slice(0, 128)
      }

      return result
    }

    // If vkey is a comma-separated string
    if (typeof vkey === "string" && vkey.includes(",")) {
      console.log("vkey is a comma-separated string")
      const values = vkey.split(",").map((item) => safeBigIntConversion(item.trim()))

      // Ensure we have exactly 128 elements
      if (values.length < 128) {
        console.warn(`vkey has only ${values.length} elements, padding to 128`)
        return [...values, ...Array(128 - values.length).fill(BigInt(0))]
      } else if (values.length > 128) {
        console.warn(`vkey has ${values.length} elements, truncating to 128`)
        return values.slice(0, 128)
      }

      return values
    }

    // If vkey is a base64-encoded string
    if (typeof vkey === "string" && isLikelyBase64(vkey)) {
      console.log("vkey appears to be base64 encoded, using specialized decoder")
      return decodeBase64VerificationKey(vkey)
    }

    // If vkey is a string but not base64 or comma-separated
    if (typeof vkey === "string") {
      console.log("vkey is a string but not recognized format, trying to decode anyway")
      try {
        // Try to decode as base64 anyway
        return decodeBase64VerificationKey(vkey)
      } catch (decodeError) {
        console.error("Error decoding string vkey:", decodeError)
      }
    }

    // If we get here, we couldn't parse the vkey
    console.error("Could not parse verification key:", vkey)
    return Array(128).fill(BigInt(0))
  } catch (error) {
    console.error("Error parsing verification key:", error)
    return Array(128).fill(BigInt(0))
  }
}

// Helper function to format proof data for Noir contract
function formatProofData(proofData: any): bigint[] {
  try {
    console.log("Formatting proof data:", typeof proofData)

    // If proofData is a string (comma-separated values)
    if (typeof proofData === "string") {
      console.log("Handling proof data as string")
      // Split the string by commas and convert each value to BigInt
      const values = proofData.split(",").map((item: string) => {
        const trimmed = item.trim()
        return trimmed ? BigInt(trimmed) : BigInt(0)
      })

      // Ensure we have exactly 439 elements (required by Noir)
      if (values.length < 439) {
        console.warn(`Proof data has only ${values.length} elements, padding to 439`)
        return [...values, ...Array(439 - values.length).fill(BigInt(0))]
      } else if (values.length > 439) {
        console.warn(`Proof data has ${values.length} elements, truncating to 439`)
        return values.slice(0, 439)
      }

      return values
    }

    // If proofData is an array-like object with a toString method that produces a comma-separated string
    if (proofData && typeof proofData.toString === "function") {
      const dataString = proofData.toString()
      if (dataString.includes(",")) {
        console.log("Converting object to string and processing as comma-separated values")
        const values = dataString.split(",").map((item: string) => {
          const trimmed = item.trim()
          return trimmed ? BigInt(trimmed) : BigInt(0)
        })

        // Ensure we have exactly 439 elements
        if (values.length < 439) {
          console.warn(`Proof data has only ${values.length} elements, padding to 439`)
          return [...values, ...Array(439 - values.length).fill(BigInt(0))]
        } else if (values.length > 439) {
          console.warn(`Proof data has ${values.length} elements, truncating to 439`)
          return values.slice(0, 439)
        }

        return values
      }
    }

    // If proofData is already an array
    if (Array.isArray(proofData)) {
      console.log("Handling proof data as array")
      const values = proofData.map((item: any) => {
        if (item === null || item === undefined) return BigInt(0)
        return BigInt(item.toString())
      })

      // Ensure we have exactly 439 elements
      if (values.length < 439) {
        console.warn(`Proof data has only ${values.length} elements, padding to 439`)
        return [...values, ...Array(439 - values.length).fill(BigInt(0))]
      } else if (values.length > 439) {
        console.warn(`Proof data has ${values.length} elements, truncating to 439`)
        return values.slice(0, 439)
      }

      return values
    }

    // If proofData has a 'proof' property that's a Uint8Array
    if (proofData && proofData.proof instanceof Uint8Array) {
      console.log("Handling proof data as object with Uint8Array proof")
      // Convert Uint8Array to array of BigInts
      const values = Array.from(proofData.proof).map((byte: unknown) => BigInt(Number(byte)))

      // Ensure we have exactly 439 elements
      if (values.length < 439) {
        console.warn(`Proof data has only ${values.length} elements, padding to 439`)
        return [...values, ...Array(439 - values.length).fill(BigInt(0))]
      } else if (values.length > 439) {
        console.warn(`Proof data has ${values.length} elements, truncating to 439`)
        return values.slice(0, 439)
      }

      return values
    }

    // If proofData is an object
    if (proofData && typeof proofData === "object") {
      console.log("Handling proof data as object")
      try {
        // Try to extract values and convert to BigInt
        const values = Object.values(proofData).map((item: any) => {
          if (item === null || item === undefined) return BigInt(0)
          return BigInt(item.toString())
        })

        // Ensure we have exactly 439 elements
        if (values.length < 439) {
          console.warn(`Proof data has only ${values.length} elements, padding to 439`)
          return [...values, ...Array(439 - values.length).fill(BigInt(0))]
        } else if (values.length > 439) {
          console.warn(`Proof data has ${values.length} elements, truncating to 439`)
          return values.slice(0, 439)
        }

        return values
      } catch (objError) {
        console.error("Error processing object values:", objError)
        // Fallback: stringify the object and try to parse it
        const jsonStr = JSON.stringify(proofData)
        console.log("Trying to parse stringified object:", jsonStr.substring(0, 100) + "...")

        // Extract numbers from the string
        const numbers = jsonStr.match(/\d+/g)
        if (numbers) {
          const values = numbers.map((num) => BigInt(num))

          // Ensure we have exactly 439 elements
          if (values.length < 439) {
            console.warn(`Extracted only ${values.length} numbers, padding to 439`)
            return [...values, ...Array(439 - values.length).fill(BigInt(0))]
          } else if (values.length > 439) {
            console.warn(`Extracted ${values.length} numbers, truncating to 439`)
            return values.slice(0, 439)
          }

          return values
        }
      }
    }

    console.error("Could not determine how to process proof data:", proofData)
    // Return a fallback array if conversion fails
    console.warn("Using fallback empty array for proof data")
    return Array(439).fill(BigInt(0))
  } catch (error) {
    console.error("Error in formatProofData:", error)
    if (error instanceof Error) {
      console.error("Error message:", error.message)
      console.error("Error stack:", error.stack)

      // If the error is about converting a comma-separated string to BigInt
      if (error.message.includes("Cannot convert") && error.message.includes("to a BigInt")) {
        console.log("Detected comma-separated string conversion error, trying alternative approach")

        try {
          // Extract the comma-separated string from the error message
          const match = error.message.match(/Cannot convert ([\d,\s]+) to a BigInt/)
          if (match && match[1]) {
            const values = match[1]
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .map((val) => BigInt(val))

            console.log(`Found ${values.length} values to convert`)

            // Ensure we have exactly 439 elements
            if (values.length < 439) {
              console.warn(`Extracted only ${values.length} values, padding to 439`)
              return [...values, ...Array(439 - values.length).fill(BigInt(0))]
            } else if (values.length > 439) {
              console.warn(`Extracted ${values.length} values, truncating to 439`)
              return values.slice(0, 439)
            }

            return values
          }
        } catch (extractError) {
          console.error("Failed to extract values from error message:", extractError)
        }
      }
    }

    // Return a fallback array if conversion fails
    console.warn("Using fallback empty array for proof data")
    return Array(439).fill(BigInt(0))
  }
}

// Helper function to get circuit tree path
async function getCircuitTreePath(circuitName: string, vkeyHash?: string): Promise<bigint[]> {
  try {
    if (!circuitName || !vkeyHash) {
      console.warn("Missing circuit name or vkeyHash for Merkle path, using fallback")
      return Array(12).fill(BigInt(0))
    }

    console.log("Getting Merkle path for circuit:", circuitName, "with hash:", vkeyHash)
    const merkleData = await getCircuitMerkleData(circuitName, vkeyHash)
    return merkleData.tree_hash_path
  } catch (error) {
    console.error("Error getting circuit tree path:", error)
    // Return a fallback array of 12 elements
    return Array(12).fill(BigInt(0))
  }
}

// Helper function to get circuit tree index
async function getCircuitTreeIndex(circuitName: string, vkeyHash?: string): Promise<bigint> {
  try {
    if (!circuitName || !vkeyHash) {
      console.warn("Missing circuit name or vkeyHash for tree index, using fallback")
      return BigInt(0)
    }

    console.log("Getting tree index for circuit:", circuitName, "with hash:", vkeyHash)
    const merkleData = await getCircuitMerkleData(circuitName, vkeyHash)
    return merkleData.tree_index
  } catch (error) {
    console.error("Error getting circuit tree index:", error)
    // Return a fallback value
    return BigInt(0)
  }
}

// Unified function to format circuit proof data structures
async function formatSubCircuit(
  proofResult: ProofResult,
  circuitType: "A" | "B" | "C" | "D",
): Promise<any> {
  try {
    console.log(`Formatting SubCircuit${circuitType} for proof:`, proofResult.name)

    // Get the proof data
    let proofData: any
    try {
      console.log("Getting proof data from:", typeof proofResult.proof)
      proofData = getProofData(proofResult.proof as string, true)
      console.log("Successfully retrieved proof data")

      // Log some information about the proof data to help with debugging
      if (proofData) {
        console.log("Proof data type:", typeof proofData)
        if (typeof proofData === "object") {
          console.log("Proof data keys:", Object.keys(proofData))
          if (proofData.proof) {
            console.log("Proof field type:", typeof proofData.proof)
            if (proofData.proof instanceof Uint8Array) {
              console.log("Proof is Uint8Array of length:", proofData.proof.length)
              // Log a sample of the proof bytes
              if (proofData.proof.length > 0) {
                console.log(
                  "Sample proof bytes:",
                  Array.from(proofData.proof.slice(0, Math.min(16, proofData.proof.length)))
                    .map((b: unknown) => {
                      const byteValue = Number(b)
                      return byteValue.toString(16).padStart(2, "0")
                    })
                    .join(" "),
                )
              }
            } else if (Array.isArray(proofData.proof)) {
              console.log("Proof is array of length:", proofData.proof.length)
            }
          }
          if (proofData.publicInputs) {
            console.log("Public inputs keys:", Object.keys(proofData.publicInputs))
          }
        }
      }
    } catch (proofError) {
      console.error("Error getting proof data:", proofError)
      proofData = { proof: new Uint8Array(), publicInputs: [] }
    }

    // Get verification key using name and hash
    let vkey: bigint[]
    try {
      // Get the verification key directly as BigInt array
      vkey = await getCircuitVerificationKey(proofResult)
      console.log("Got vkey array:", vkey.length, "elements")

      // Log some sample values to verify they look like proper field elements
      if (vkey.length > 0) {
        console.log(
          "Sample vkey values:",
          vkey
            .slice(0, 3)
            .map((v) => v.toString())
            .join(", "),
          "...",
        )
      }

      // Ensure we have exactly 128 elements as required by Noir
      if (vkey.length < 128) {
        console.warn(`vkey has only ${vkey.length} elements, padding to 128`)
        vkey = [...vkey, ...Array(128 - vkey.length).fill(BigInt(0))]
      } else if (vkey.length > 128) {
        console.warn(`vkey has ${vkey.length} elements, truncating to 128`)
        vkey = vkey.slice(0, 128)
      }

      console.log("Successfully prepared verification key with 128 elements")
    } catch (vkeyError) {
      console.error(`Error getting verification key for SubCircuit${circuitType}:`, vkeyError)
      vkey = Array(128).fill(BigInt(0))
    }

    // Format the proof data
    let formattedProofData: bigint[]
    try {
      formattedProofData = formatProofData(proofData)
      console.log("Successfully formatted proof data with", formattedProofData.length, "elements")

      // Log some sample values to verify they look like proper field elements
      if (formattedProofData.length > 0) {
        console.log(
          "Sample proof values:",
          formattedProofData
            .slice(0, 3)
            .map((v) => v.toString())
            .join(", "),
          "...",
        )
      }

      // Ensure we have exactly 439 elements as required by Noir
      if (formattedProofData.length < 439) {
        console.warn(`Proof data has only ${formattedProofData.length} elements, padding to 439`)
        formattedProofData = [
          ...formattedProofData,
          ...Array(439 - formattedProofData.length).fill(BigInt(0)),
        ]
      } else if (formattedProofData.length > 439) {
        console.warn(`Proof data has ${formattedProofData.length} elements, truncating to 439`)
        formattedProofData = formattedProofData.slice(0, 439)
      }

      console.log("Successfully prepared proof data with 439 elements")
    } catch (formatError) {
      console.error("Error formatting proof data:", formatError)
      formattedProofData = Array(439).fill(BigInt(0))
    }

    // Extract public inputs based on circuit type
    let publicInputs: bigint[] = []

    try {
      switch (circuitType) {
        case "A": // DSC proof
          const commitment = getCommitmentFromDSCProof(proofData)
          publicInputs = [commitment]
          console.log("Successfully retrieved commitment:", commitment.toString())
          break

        case "B": // ID Data proof
          const commitmentInB = getCommitmentInFromIDDataProof(proofData)
          const commitmentOutB = getCommitmentOutFromIDDataProof(proofData)
          publicInputs = [commitmentInB, commitmentOutB]
          console.log("Successfully retrieved commitments:", {
            in: commitmentInB.toString(),
            out: commitmentOutB.toString(),
          })
          break

        case "C": // Integrity proof
          const commitmentInC = getCommitmentInFromIntegrityProof(proofData)
          const commitmentOutC = getCommitmentOutFromIntegrityProof(proofData)
          publicInputs = [commitmentInC, commitmentOutC]
          console.log("Successfully retrieved commitments:", {
            in: commitmentInC.toString(),
            out: commitmentOutC.toString(),
          })
          break

        case "D": // Disclosure proof
          const commitmentInD = getCommitmentInFromDisclosureProof(proofData)
          const nullifier = getNullifierFromDisclosureProof(proofData)
          publicInputs = [commitmentInD, nullifier]
          console.log("Successfully retrieved commitment and nullifier:", {
            in: commitmentInD.toString(),
            nullifier: nullifier.toString(),
          })
          break
      }
    } catch (extractionError) {
      console.error(`Error extracting public inputs for SubCircuit${circuitType}:`, extractionError)
      publicInputs = circuitType === "A" ? [BigInt(0)] : [BigInt(0), BigInt(0)]
    }

    // Get Merkle tree data for the circuit
    let treeHashPath: bigint[]
    let treeIndex: bigint

    try {
      console.log("Getting Merkle tree data for circuit:", proofResult.name)
      treeHashPath = await getCircuitTreePath(proofResult.name || "", proofResult.vkeyHash)
      treeIndex = await getCircuitTreeIndex(proofResult.name || "", proofResult.vkeyHash)
      console.log("Successfully retrieved Merkle tree data")
      console.log(
        "Tree hash path:",
        treeHashPath.map((p) => p.toString().substring(0, 10) + "..."),
      )
      console.log("Tree index:", treeIndex.toString())
    } catch (merkleError) {
      console.error("Error getting Merkle tree data:", merkleError)
      treeHashPath = Array(12).fill(BigInt(0))
      treeIndex = BigInt(0)
    }

    // Create the base response object
    const response = {
      vkey: vkey,
      proof: formattedProofData,
      key_hash: BigInt(proofResult.vkeyHash || "0"),
      public_inputs: publicInputs,
      tree_hash_path: treeHashPath,
      tree_index: treeIndex,
    }

    // Add disclosed_data for circuit D only
    if (circuitType === "D") {
      try {
        const disclosedData = proofData.publicInputs.disclosedData
        console.log("Successfully retrieved disclosed data")
        return {
          ...response,
          disclosed_data: disclosedData,
        }
      } catch (dataError) {
        console.error("Error getting disclosed data:", dataError)
        return {
          ...response,
          disclosed_data: undefined,
        }
      }
    }

    return response
  } catch (error) {
    console.error(`Error in formatSubCircuit${circuitType}:`, error)
    if (error instanceof Error) {
      console.error("Error message:", error.message)
      console.error("Error stack:", error.stack)
    }

    // Return a fallback structure
    const fallbackResponse = {
      vkey: Array(128).fill(BigInt(0)),
      proof: Array(439).fill(BigInt(0)),
      key_hash: BigInt(proofResult.vkeyHash || "0"),
      public_inputs: circuitType === "A" ? [BigInt(0)] : [BigInt(0), BigInt(0)],
      tree_hash_path: Array(12).fill(BigInt(0)),
      tree_index: BigInt(0),
    }

    // Add disclosed_data for circuit D
    if (circuitType === "D") {
      return {
        ...fallbackResponse,
        disclosed_data: undefined,
      }
    }

    return fallbackResponse
  }
}

// Wrapper functions to maintain backward compatibility
async function formatSubCircuitA(proofResult: ProofResult): Promise<any> {
  return formatSubCircuit(proofResult, "A")
}

async function formatSubCircuitB(proofResult: ProofResult): Promise<any> {
  return formatSubCircuit(proofResult, "B")
}

async function formatSubCircuitC(proofResult: ProofResult): Promise<any> {
  return formatSubCircuit(proofResult, "C")
}

async function formatSubCircuitD(proofResult: ProofResult): Promise<any> {
  return formatSubCircuit(proofResult, "D")
}

// Helper function to safely convert a string to BigInt
function safeBigIntConversion(input: string): bigint {
  try {
    // Remove any non-numeric characters (except for negative sign)
    const cleanedInput = input.trim().replace(/[^0-9-]/g, "")
    return cleanedInput ? BigInt(cleanedInput) : BigInt(0)
  } catch (error) {
    console.error("Error converting to BigInt:", error, "Input was:", input)
    return BigInt(0)
  }
}

// Helper function to convert verification key array to BigInt array
function convertVkeyToBigIntArray(vkeyArray: bigint[] | string[]): bigint[] {
  console.log("Converting vkey array to BigInt array, length:", vkeyArray.length)

  try {
    // If the array already contains BigInts, just return it
    if (vkeyArray.length > 0 && typeof vkeyArray[0] === "bigint") {
      return vkeyArray as bigint[]
    }

    // Otherwise, convert string array to BigInt array
    return (vkeyArray as string[]).map((item: string) => {
      if (typeof item !== "string") {
        console.log("Non-string item in vkey array:", typeof item)
        return BigInt(0)
      }

      return safeBigIntConversion(item)
    })
  } catch (error) {
    console.error("Error converting vkey array to BigInt array:", error)
    // Return a fallback array
    return Array(vkeyArray.length || 128).fill(BigInt(0))
  }
}

// Format all proofs for the smart contract
async function formatProofsForContract(proofs: ProofResult[]): Promise<
  | {
      circuit_registry_root: bigint
      certificate_registry_root: bigint
      current_date: string
      dg1_mask: Uint8Array //0
      dg1_reveal: Uint8Array //0
      service_scope: bigint ////poseidon2hash of the domain name
      service_subscope: bigint //
      scoped_nullifier: bigint
      proof_a: any
      proof_b: any
      proof_c: any
      proof_d: any
    }
  | undefined
> {
  try {
    console.log("Starting formatProofsForContract with proofs:", proofs)
    // Find each proof by verification key hash

    console.log("Found proofs:", {
      dscProof: proofs[0]?.name,
      idDataProof: proofs[1]?.name,
      integrityProof: proofs[2]?.name,
      disclosureProof: proofs[3]?.name,
    })

    // Create fallback values
    let certificateRegistryRoot = BigInt(0)
    let currentDate = formatCurrentDate()
    let scopedNullifier = BigInt(0)

    // Format the proofs with fallbacks if any are missing
    let formattedProofA, formattedProofB, formattedProofC, formattedProofD

    // Try to extract data from proofs if available
    try {
      if (proofs[0]) {
        // Extract the DSC proof data to get certificate registry root
        console.log("Extracting DSC proof data")
        try {
          const dscProofData = getProofData(proofs[0].proof as string, true)
          certificateRegistryRoot = getMerkleRootFromDSCProof(dscProofData)
          console.log("Certificate registry root:", certificateRegistryRoot)
        } catch (dscError) {
          console.error("Error extracting DSC proof data:", dscError)
        }

        // Format proof A
        console.log("Formatting proof A (DSC)")
        formattedProofA = await formatSubCircuitA(proofs[0])
      }

      if (proofs[1]) {
        // Format proof B
        console.log("Formatting proof B (ID Data)")
        formattedProofB = await formatSubCircuitB(proofs[1])
      }

      if (proofs[2]) {
        // Get current date from integrity proof
        console.log("Extracting integrity proof data")
        try {
          const integrityProofData = getProofData(proofs[2].proof as string, true)
          const currentDateValue = getCurrentDateFromIntegrityProof(integrityProofData)
          if (currentDateValue) {
            currentDate = String(currentDateValue)
          }
          console.log("Current date:", currentDate)
        } catch (integrityError) {
          console.error("Error extracting integrity proof data:", integrityError)
        }

        // Format proof C
        console.log("Formatting proof C (Integrity)")
        formattedProofC = await formatSubCircuitC(proofs[2])
      }

      if (proofs[3]) {
        // Get nullifier from disclosure proof
        console.log("Extracting disclosure proof data")
        try {
          const disclosureProofData = getProofData(proofs[3].proof as string, true)
          scopedNullifier = getNullifierFromDisclosureProof(disclosureProofData)
          console.log("Scoped nullifier:", scopedNullifier)
        } catch (disclosureError) {
          console.error("Error extracting disclosure proof data:", disclosureError)
        }
        // Format proof D
        console.log("Formatting proof D (Disclosure)")
        formattedProofD = await formatSubCircuitD(proofs[3])
      }
    } catch (proofFormatError) {
      console.error("Error formatting proofs:", proofFormatError)
    }

    // Get the circuit registry root
    const circuitRegistryRoot = getCircuitRegistryRoot()
    console.log("Circuit registry root:", circuitRegistryRoot.toString())

    // Create service scope and subscope
    const serviceScope = calculateServiceScope("obsidion-wallet-personhood")
    const serviceSubscope = BigInt(0) // This might be a specific value for your application

    // Create placeholder DG1 mask and reveal arrays (95 bytes each)
    const dg1Mask = new Uint8Array(95)
    const dg1Reveal = new Uint8Array(95)

    console.log("Returning formatted proof data")
    return {
      circuit_registry_root: circuitRegistryRoot,
      certificate_registry_root: certificateRegistryRoot,
      current_date: currentDate,
      dg1_mask: dg1Mask,
      dg1_reveal: dg1Reveal,
      service_scope: serviceScope,
      service_subscope: serviceSubscope,
      scoped_nullifier: scopedNullifier,
      proof_a: formattedProofA,
      proof_b: formattedProofB,
      proof_c: formattedProofC,
      proof_d: formattedProofD,
    }
  } catch (error) {
    console.error("Error in formatProofsForContract:", error)
    if (error instanceof Error) {
      console.error("Error message:", error.message)
      console.error("Error stack:", error.stack)
    }

    // Return a fallback structure with default values
    console.warn("Using fallback values for contract proof data")
    return undefined
  }
}

// Export the necessary functions
export {
  formatProofsForContract,
  formatCurrentDate,
  calculateServiceScope,
  getCircuitVerificationKey,
  formatProofData,
  getCircuitTreePath,
  getCircuitTreeIndex,
  formatSubCircuitA,
  formatSubCircuitB,
  formatSubCircuitC,
  formatSubCircuitD,
  convertVkeyToBigIntArray,
  safeBigIntConversion,
}
