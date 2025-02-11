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
} from "./zklogin/utils.js"
import { PublicKeyRegistry } from "./zklogin/PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { createAccount } from "@aztec/accounts/testing"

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
 * Adds or updates an email entry in the email accounts registry
 */
function saveEmailToRegistry(address: string, email: string) {
  let emailAccounts: EmailEntry[] = []
  const stored = localStorage.getItem(storageKey.emailAccounts)

  if (stored) {
    emailAccounts = JSON.parse(stored)
    // Update existing entry if address exists
    const existingIndex = emailAccounts.findIndex((entry) => entry.address === address)
    if (existingIndex !== -1) {
      emailAccounts[existingIndex] = {
        email,
        address,
        timestamp: Date.now(),
      }
    } else {
      // Add new entry
      emailAccounts.push({
        email,
        address,
        timestamp: Date.now(),
      })
    }
  } else {
    // Create first entry
    emailAccounts = [
      {
        email,
        address,
        timestamp: Date.now(),
      },
    ]
  }

  localStorage.setItem(storageKey.emailAccounts, JSON.stringify(emailAccounts))
}

/**
 * Gets the registered email for a given wallet address from the registry
 */
export function getRegisteredEmail(walletAddress: string): string | null {
  const stored = localStorage.getItem(storageKey.emailAccounts)
  if (!stored) return null

  const emailAccounts: EmailEntry[] = JSON.parse(stored)
  const entry = emailAccounts.find((entry) => entry.address === walletAddress)
  return entry?.email || null
}

interface GoogleJwtPayload {
  email: string
  sub: string
  aud: string
}

export async function prepareJwtFromGoogle(jwt: string, publicKeyRegistry: PublicKeyRegistry) {
  console.log("jwt", jwt)
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )
  console.log("header_and_payload", header_and_payload)

  const payload_json = utils.arrayPadEnd(
    Array.from(Base64.toBytes(payloadBase64Url)),
    JWT_PAYLOAD_JSON_MAX_LEN,
    " ".charCodeAt(0),
  )
  console.log("payload_json", payload_json)

  const sigHex = Base64.toHex(signatureBase64Url)
  console.log("sigHex", sigHex)

  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)
  console.log("signature_limbs", signature_limbs)

  const jwtDecoded = decodeJwt(jwt)
  console.log("jwtDecoded", jwtDecoded)

  const iss = jwtDecoded.payload.iss
  console.log("iss", iss)

  const issBytes = utils.arrayPadEnd(Array.from(Bytes.fromString(iss)), JWT_ISS_MAX_LEN, 0)
  console.log("issBytes", issBytes)

  const aud = jwtDecoded.payload.aud
  console.log("aud", aud)

  // const aud_bytes = utils.arrayPadEnd(Array.from(Bytes.fromString(aud)), JWT_AUD_MAX_LEN, 0)
  // console.log("aud_bytes", aud_bytes)

  const publicKey = await publicKeyRegistry.getPublicKeyByKid(jwtDecoded.header.kid)
  console.log("publicKey", publicKey)
  console.log("publicKey.limbs.publickeylimbs", publicKey.limbs.public_key_limbs)
  console.log("publicKey.limbs.publickeyredc", publicKey.limbs.public_key_redc_limbs)
  console.log("publicKey.hash", publicKey.hash)

  const jwt_iat = jwtDecoded.payload.iat
  console.log("jwt_iat", jwt_iat)

  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)
  console.log("jwtDecoded.payload.nonce", jwtDecoded.payload.nonce)
  console.log("jwt_nonce", jwt_nonce)

  const email = jwtDecoded.payload.email
  console.log("email", email)
  const emailBytes = emailToFixedByteArray(email)
  console.log("emailBytes", emailBytes)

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
    // aud_bytes,
  }

  return input
}
//this will be the call that the user makes to register their email.
//can make the type for the credentialResponse.

//using the aztec posiedon for now.
//acc not sure how the pop up happens.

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
    const call = emailRegistry.withWallet(account).methods.add_email(input)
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

    // Only store email in registry after successful transaction
    const walletAddress = account.getAddress().toString()
    const decoder = new TextDecoder()
    const nullIndex = input.email_bytes.indexOf(0)
    const cleanBytes = nullIndex === -1 ? input.email_bytes : input.email_bytes.slice(0, nullIndex)
    const email = decoder.decode(cleanBytes)
    console.log("Storing email in registry...")

    try {
      saveEmailToRegistry(walletAddress, email)
      console.log("Email stored successfully")
    } catch (storageError) {
      console.error("Failed to store email in local storage:", storageError)
      // Don't throw here as the blockchain transaction was successful
    }

    return {
      txHash,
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
    console.log("Got deployer account:", await deployer.getPXEInfo())

    if (storedEmailRegistry) {
      try {
        console.log("Attempting to connect to existing email registry...")
        const emailRegistry = await EmailRegistryContract.at(
          AztecAddress.fromString(storedEmailRegistry),
          deployer,
        )
        console.log("Successfully connected to existing email registry")
        return emailRegistry
      } catch (error) {
        console.error("Failed to connect to existing email registry:", error)
        console.log("Removing invalid email registry address from storage")
        localStorage.removeItem(storageKey.emailRegistry)
      }
    }

    if (sync) {
      console.log("Sync mode enabled, skipping deployment")
      return undefined
    }

    console.log("Deploying new email registry contract...")
    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      deployer,
      deployer.getAddress(),
    )

    const emailRegistry = await emailRegistryDeployment.send().deployed()
    console.log("Successfully deployed new email registry at:", emailRegistry.address.toString())

    //initialise the public key registry and update contract with Google's keys
    const publicKeyRegistry = new PublicKeyRegistry()
    console.log("Fetching Google public keys...")

    // Get all keys from Google's endpoint
    const response = await fetch("https://www.googleapis.com/oauth2/v3/certs")
    const { keys } = await response.json()
    console.log("Found Google keys:", keys)

    // Get the first key's kid
    const firstKey = keys[0]
    console.log("Using key with kid:", firstKey.kid)

    const publicKeys = await publicKeyRegistry.getPublicKeyByKid(firstKey.kid)
    console.log("Found public key:", publicKeys)

    // The limbs are already computed in the PublicKeyRegistry class
    console.log("Public key limbs:", publicKeys.limbs.public_key_limbs)
    console.log("Public key redc limbs:", publicKeys.limbs.public_key_redc_limbs)
    console.log("Public key hash:", publicKeys.hash)

    // Update the contract with the key hash
    console.log("Updating contract with key hash:", publicKeys.hash)
    const hashField = Fr.fromString(publicKeys.hash)
    const tx = await emailRegistry
      .withWallet(deployer)
      .methods.update_google_public_key_hash(hashField)
      .send()
    await tx.wait()
    console.log("Successfully updated contract with key hash")

    localStorage.setItem(storageKey.emailRegistry, emailRegistry.address.toString())

    //send two dummy transactions to update the shared mutable

    await createAccount(pxe)
    await createAccount(pxe)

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
      saveEmailToRegistry(walletAddress, email)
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
