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

export async function prepareJwtFromGoogle(jwt: string, publicKeyRegistry: PublicKeyRegistry) {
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

  //not passing in the aud and iss, these are hardcoded in the contract.

  const publicKey = await publicKeyRegistry.getPublicKeyByKid(jwtDecoded.header.kid)

  const jwt_iat = jwtDecoded.payload.iat

  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

  const email = jwtDecoded.payload.email
  const emailBytes = emailToFixedByteArray(email)

  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    jwt_iat,
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    public_key_hash: publicKey.hash,
    jwt_nonce,
    email_bytes: emailBytes,
  }

  return input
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
      const tx = await emailRegistry
        .withWallet(account)
        .methods.add_email(input)
        .send({ ...sendOptions })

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
  pxe: PXE,
  sync?: boolean,
): Promise<EmailRegistryContract | undefined> => {
  console.log("Initializing email registry...")
  const storedEmailRegistry = localStorage.getItem(storageKey.emailRegistry)
  console.log("Stored email registry address:", storedEmailRegistry)

  try {
    const deployer = (await getTestAccounts(pxe))[0]

    if (storedEmailRegistry) {
      try {
        const emailRegistry = await EmailRegistryContract.at(
          AztecAddress.fromString(storedEmailRegistry),
          deployer,
        )
        return emailRegistry
      } catch (error) {
        console.error("Failed to connect to existing email registry:", error)
        localStorage.removeItem(storageKey.emailRegistry)
      }
    }

    if (sync) {
      console.log("Sync mode enabled, skipping deployment")
      return undefined
    }

    const emailRegistryDeployer = await createEmailRegistryDeployer(pxe)
    const { emailRegistry } = await emailRegistryDeployer.deployAndInitialize()
    return emailRegistry
  } catch (error) {
    console.error("Failed to initialize email registry:", error)
    throw new Error("Failed to initialize email registry")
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
export function emailToFixedByteArray(email: string): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(email) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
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

  const emailBytes = emailToFixedByteArray(currentEmail)
  console.log("old emailBytes: ", emailBytes)
  const emailFields = bytesToFields(emailBytes)
  console.log("old emailFields: ", emailFields)
  const oldEmailHashFr = poseidon2Hash(emailFields)
  console.log("oldEmailHashFr: ", oldEmailHashFr)

  // Convert Fr to Field type expected by the contract
  const oldEmailHash = Fr.fromString(oldEmailHashFr.toString())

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
export async function getRegisteredAddress(email: string, pxe: PXE): Promise<string | null> {
  try {
    const emailRegistry = await getEmailRegistry(pxe)
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    // Hash the email using the same method as in the contract
    const emailBytes = emailToFixedByteArray(email)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = poseidon2Hash(emailFields)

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
