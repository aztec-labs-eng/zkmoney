import { AccountWallet, FieldLike, NoFeePaymentMethod, SendMethodOptions } from "@aztec/aztec.js"
import { KernelAccountWalletWithKey } from "src/backend"
import { PXE } from "@aztec/circuit-types"
import { AztecAddress, deriveKeys, Fr, GasSettings } from "@aztec/circuits.js"
import { EmailRegistryContract } from "@obsidion/kernel"
import { getTestAccounts } from "src/utils/testAccounts"
import { Fieldable } from "@aztec/foundation/serialize"
import { jwtDecode } from "jwt-decode"
import { Base64, Bytes, Hex } from "ox"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { utils } from "@shield-labs/utils"
import {
  noirPackBytes,
  toBoundedVec,
  splitJwt,
  decodeJwt,
  blockNumberToNoirNonce,
  sendSubHashToBackend,
  getSubHashFromBackend,
} from "./utils.js"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { sendEmptyTxs } from "@obsidion/kernel/dist/src/kernel/utils/helper.js"
import { createEmailRegistryDeployer } from "../deployers/deployEmailRegistry.js"

const JWT_HEADER_MAX_LEN = 256
const JWT_PAYLOAD_JSON_MAX_LEN = 768
const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 128
const EMAIL_LEN = 64
const JWT_ISS_MAX_LEN = 32

const STORAGE_KEY_PREFIX = "obsidion_wallet_"

const storageKey = {
  emailRegistry: `${STORAGE_KEY_PREFIX}email_registry`,
  emailAccounts: `${STORAGE_KEY_PREFIX}email_accounts`,
}

interface EmailEntry {
  email: string
  address: string
  timestamp: number
}

/**
 * Updates the local cache of email-to-address mapping
 */
function saveEmailToCache(address: string, email: string) {
  let emailAccounts: EmailEntry[] = []
  const stored = localStorage.getItem(storageKey.emailAccounts)
  const normalizedAddress = address.toLowerCase()

  if (stored) {
    emailAccounts = JSON.parse(stored)
    // Update existing entry if address exists
    const existingIndex = emailAccounts.findIndex(
      (entry) => entry.address.toLowerCase() === normalizedAddress,
    )
    if (existingIndex !== -1) {
      emailAccounts[existingIndex] = {
        email,
        address: normalizedAddress,
        timestamp: Date.now(),
      }
    } else {
      // Add new entry
      emailAccounts.push({
        email,
        address: normalizedAddress,
        timestamp: Date.now(),
      })
    }
  } else {
    // Create first entry
    emailAccounts = [
      {
        email,
        address: normalizedAddress,
        timestamp: Date.now(),
      },
    ]
  }

  localStorage.setItem(storageKey.emailAccounts, JSON.stringify(emailAccounts))
}

/**
 * Gets the registered email for a given wallet address from local storage
 */
export function getRegisteredEmail(address: string): string | null {
  try {
    const stored = localStorage.getItem(storageKey.emailAccounts)
    if (!stored) return null

    const emailAccounts: EmailEntry[] = JSON.parse(stored)
    const normalizedAddress = address.toLowerCase()
    const entry = emailAccounts.find((entry) => entry.address.toLowerCase() === normalizedAddress)
    return entry?.email || null
  } catch (error) {
    console.error("Failed to get email from local storage:", error)
    return null
  }
}

export interface JwtInput {
  header_and_payload: { storage: number[]; len: number }
  payload_json: number[]
  signature_limbs: string[]
  jwt_iat: number
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  jwk_id: `0x${string}`
  jwt_nonce: number[]
  email_bytes: Uint8Array
}

export async function prepareJwtFromGoogle(
  jwt: string,
  publicKeyRegistry: PublicKeyRegistry,
): Promise<{ input: JwtInput; subHash: bigint; emailHash: bigint }> {
  console.log("jwt", jwt)
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )

  const payload_json = utils.arrayPadEnd(
    Array.from(Base64.toBytes(payloadBase64Url)),
    JWT_PAYLOAD_JSON_MAX_LEN,
    " ".charCodeAt(0),
  )

  const sigHex = Base64.toHex(signatureBase64Url)

  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  const jwtDecoded = decodeJwt(jwt)

  const publicKey = await publicKeyRegistry.getPublicKeyByJwt(jwt)

  const jwt_iat = jwtDecoded.payload.iat

  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub)
  const subHash = await poseidon2Hash(bytesToFields(subBytes))
  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email)
  const emailHash = await poseidon2Hash(bytesToFields(emailBytes))

  // Convert Base64 exponent to bigint
  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)

  // Get jwk_id from the public key
  const jwk_id = publicKey.jwk_id!

  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    jwt_iat,
    public_key_e: eBigInt.toString(),
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    jwk_id,
    jwt_nonce,
    email_bytes: emailBytes,
  }

  console.log("input", input)

  return { input, subHash, emailHash }
}

export const registerEmail = async (
  emailRegistry: EmailRegistryContract,
  account: KernelAccountWalletWithKey | AccountWallet,
  input: any, //TODO: add the type
) => {
  const storedEmailRegistry = localStorage.getItem(storageKey.emailRegistry)
  if (!storedEmailRegistry) {
    console.error("Email registry contract address not found in localStorage")
    throw new Error("Email registry not initialized")
  }
  // Try to update the keys through the backend
  try {
    const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010"
    const response = await fetch(`${BACKEND_URL}/api/email-registry/update-jwk-id`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contractAddress: emailRegistry.address.toString(),
      }),
    })

    if (response.ok) {
      console.log("JWK IDs updated, retrying validation...")
      // Try the validation again
      const isNowValid = await emailRegistry.methods.is_valid_jwk(input.jwk_id).simulate()
      console.log(`Rechecked JWK ID ${input.jwk_id} - Valid: ${isNowValid}`)

      if (!isNowValid) {
        throw new Error(
          `JWT ID ${input.jwk_id} still not registered in contract after update. Please try again later.`,
        )
      }
    } else {
      throw new Error(`JWT ID ${input.jwk_id} not registered in contract. Failed to update keys.`)
    }
  } catch (error) {
    throw new Error(
      `JWT ID ${input.jwk_id} not registered in contract. Please ensure Google keys are properly synchronized.`,
    )
  }

  try {
    console.log("Starting email registration...")
    const walletAddress = account.getAddress().toString()
    console.log("Account address for registration:", walletAddress)

    // Decode the email being registered
    const decoder = new TextDecoder()
    const nullIndex = input.email_bytes.indexOf(0)
    const cleanBytes = nullIndex === -1 ? input.email_bytes : input.email_bytes.slice(0, nullIndex)
    const email = decoder.decode(cleanBytes)

    // Send transaction to register email in contract
    const nonce = Fr.random()
    const sendOptions: SendMethodOptions = {
      fee: {
        gasSettings: GasSettings.default({
          maxFeesPerGas: await account.getCurrentBaseFees(),
        }),
      },
      nonce: nonce,
      cancellable: true,
    }

    try {
      const tx = await emailRegistry.methods.add_email(input).send({ ...sendOptions })

      // Wait for transaction confirmation
      await tx.wait()

      // Update local cache
      saveEmailToCache(walletAddress, email)

      return { txHash: await tx.getTxHash() }
    } catch (error: any) {
      if (error.message?.includes("authenticator not installed")) {
        throw new Error(
          "This account needs to be set up with authentication before registering an email. Please create a new account first.",
        )
      }
      throw error
    }
  } catch (error) {
    console.error("Email registration failed:", error)
    throw new Error(error instanceof Error ? error.message : "Email registration failed")
  }
}

export const getEmailRegistry = async (
  account: KernelAccountWalletWithKey,
): Promise<EmailRegistryContract | undefined> => {
  if (!import.meta.env.VITE_BACKEND_URL) {
    throw new Error("Backend URL not configured. Please check your .env file.")
  }
  const backendUrl = import.meta.env.VITE_BACKEND_URL

  try {
    const response = await fetch(`${backendUrl}/api/email-registry/address`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
      },
    })

    if (!response.ok) {
      throw new Error(`Backend server error: ${response.status} ${response.statusText}`)
    }

    const data = await response.json()

    if (!data || !data.success) {
      console.log("No existing registry found, attempting to deploy new one...")
      try {
        const deployResponse = await fetch(`${backendUrl}/api/email-registry/deploy`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
        })

        if (!deployResponse.ok) {
          throw new Error(`Deploy failed: ${deployResponse.status} ${deployResponse.statusText}`)
        }

        const deployData = await deployResponse.json()
        if (!deployData.success || !deployData.address) {
          throw new Error("Deploy response missing address")
        }

        return EmailRegistryContract.at(AztecAddress.fromString(deployData.address), account)
      } catch (error) {
        console.error("Failed to deploy new email registry:", error)
        throw new Error(
          "Failed to deploy new email registry. Check if the backend server is running.",
        )
      }
    }

    if (!data.address) {
      throw new Error("Backend response missing address")
    }

    console.log("Creating contract instance at address:", data.address)
    const emailRegistry = await EmailRegistryContract.at(
      AztecAddress.fromString(data.address),
      account,
    )

    return emailRegistry
  } catch (error) {
    console.error("Failed to initialize email registry:", error)
    if (error instanceof Error) {
      throw error
    }
    throw new Error("Failed to initialize email registry. Check if the backend server is running.")
  }
}

export function paddedByte32(bytes: Uint8Array): Uint8Array {
  const fixedArray = new Uint8Array(32) // Initializes 64-byte array filled with zeros
  fixedArray.set(bytes.slice(0, 32)) // Truncate if necessary
  return fixedArray
}

/**
 * Converts an email string into a fixed 64-byte Uint8Array.
 * Pads with zeros if shorter, truncates if longer.
 */
export function stringToFixedByteArray(string: string): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
  return fixedArray
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}

export const changeEmail = async (
  emailRegistry: EmailRegistryContract,
  account: KernelAccountWalletWithKey | AccountWallet,
  currentEmail: string,
  input: any, // TODO: add type
) => {
  const storedEmailRegistry = localStorage.getItem(storageKey.emailRegistry)
  if (!storedEmailRegistry) {
    console.error("Email registry contract address not found in localStorage")
    throw new Error("Email registry not initialized")
  }

  const emailBytes = stringToFixedByteArray(currentEmail)
  console.log("old emailBytes: ", emailBytes)
  const emailFields = bytesToFields(emailBytes)
  console.log("old emailFields: ", emailFields)
  const oldEmailHashFr = poseidon2Hash(emailFields)
  console.log("oldEmailHashFr: ", oldEmailHashFr)

  //get the subHash from the backend
  const subHash = await getSubHashFromBackend(oldEmailHashFr)
  console.log("subHash: ", subHash)
  const oldEmailHash = await poseidon2Hash([BigInt(subHash), oldEmailHashFr])

  try {
    console.log("Starting email change...")
    console.log("Account address:", account.getAddress().toString())

    const nonce = Fr.random()
    const sendOptions: SendMethodOptions = {
      fee: {
        gasSettings: GasSettings.default({
          maxFeesPerGas: await account.getCurrentBaseFees(),
        }),
      },
      nonce: nonce,
      cancellable: true,
    }

    console.log("Preparing contract call...")
    const call = emailRegistry.withWallet(account).methods.change_email(oldEmailHash, input)
    console.log("Contract call details:", {
      from: account.getAddress().toString(),
      to: emailRegistry.address.toString(),
    })

    console.log("Sending transaction...")
    const tx = await call.send({ ...sendOptions })
    const txHash = await tx.getTxHash()
    console.log("Transaction hash:", txHash)

    // Wait for transaction to be included in a block
    console.log("Waiting for transaction confirmation...")
    await tx.wait()
    console.log("Transaction confirmed")

    // Update email in local registry after successful transaction
    const walletAddress = account.getAddress().toString()
    const decoder = new TextDecoder()
    const nullIndex = input.email_bytes.indexOf(0)
    const cleanBytes = nullIndex === -1 ? input.email_bytes : input.email_bytes.slice(0, nullIndex)
    const email = decoder.decode(cleanBytes)
    console.log("Updating email in registry...")

    try {
      saveEmailToCache(walletAddress, email)
      console.log("Email updated successfully")
    } catch (storageError) {
      console.error("Failed to update email in local storage:", storageError)
    }

    return {
      txHash,
    }
  } catch (error) {
    console.error("Email change failed:", error)
    throw new Error(error instanceof Error ? error.message : "Email change failed")
  }
}

/**
 * Removes an email entry from the registry for a given wallet address
 */
export function removeEmailFromRegistry(walletAddress: string) {
  const stored = localStorage.getItem(storageKey.emailAccounts)
  if (!stored) return

  let emailAccounts: EmailEntry[] = JSON.parse(stored)
  emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
  localStorage.setItem(storageKey.emailAccounts, JSON.stringify(emailAccounts))
}
/**
 * Gets the registered address for a given email from the registry
 */
export async function getRegisteredAddress(
  email: string,
  kernelAccount: KernelAccountWalletWithKey,
): Promise<string | null> {
  try {
    const emailRegistry = await getEmailRegistry(kernelAccount)
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    // Hash the email using the same method as in the contract
    const emailBytes = stringToFixedByteArray(email)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)

    //get the subHash from the backend
    const subHash = await getSubHashFromBackend(preEmailHash)

    const emailHash = await poseidon2Hash([BigInt(subHash), preEmailHash])

    // Query the registry
    const associatedAddress = await emailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    return associatedAddress ? associatedAddress.toString() : null
  } catch (error) {
    console.error("Failed to get address from registry:", error)
    return null
  }
}

//if adding the email is successful, send the sub of the jwt to the backend to store, this is the salt value
