import { AccountWallet, NoFeePaymentMethod, SendMethodOptions } from "@aztec/aztec.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { PXE } from "@aztec/circuit-types"
import { AztecAddress, deriveKeys, Fr, GasSettings } from "@aztec/circuits.js"
import { createAccount } from "@aztec/accounts/testing"
import { Fieldable } from "@aztec/foundation/serialize"
import { jwtDecode } from "jwt-decode"
import { Base64, Bytes, Hex } from "ox"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { utils } from "@shield-labs/utils"
import {
  pedersenHash,
  noirPackBytes,
  toBoundedVec,
  splitJwt,
  decodeJwt,
  blockNumberToNoirNonce,
} from "./utilstest.js"
import { PublicKeyRegistry } from "./PublicKeyRegistrytest.js"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"

const JWT_HEADER_MAX_LEN = 256
const JWT_PAYLOAD_JSON_MAX_LEN = 768
const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 256
const EMAIL_LEN = 64
const JWT_ISS_MAX_LEN = 32

interface GoogleJwtPayload {
  email: string
  sub: string
  aud: string
}

export async function prepareJwtFromGoogle(jwt: string, publicKeyRegistry: PublicKeyRegistry) {
  console.log("\n=== Preparing JWT ===")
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
  console.log("JWT kid:", jwtDecoded.header.kid)

  const publicKey = await publicKeyRegistry.getPublicKeyByKid(jwtDecoded.header.kid)
  console.log("Found public key with kid:", publicKey.kid)
  console.log("Public key hash:", publicKey.hash)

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

  console.log("=== JWT Preparation Complete ===")
  console.log("Public key hash in input:", input.public_key_hash)
  console.log("===============================\n")

  return input
}
//this will be the call that the user makes to register their email.
//can make the type for the credentialResponse.

//using the aztec posiedon for now.
//acc not sure how the pop up happens.

export const registerEmail = async (
  emailRegistry: EmailRegistryContract,
  account: KernelAccountWalletWithKey | AccountWallet,
  input: any,
  emailRegistryAddress: AztecAddress,
) => {
  console.log("\n=== Registering Email ===")
  console.log("Input public key hash:", input.public_key_hash)
  const sendOptions = await getSendOptions(account)
  const call = emailRegistry.withWallet(account).methods.new_add_email(input)
  const tx = call.send({ ...sendOptions })
  const txHash = await tx.getTxHash()
  return {
    txHash,
  }
}

export const addGooglePublicKeyHash = async (
  emailRegistry: EmailRegistryContract,
  deployer: AccountWallet,
  googlePublicKeyHash: any,
) => {
  console.log("\n=== Adding Google Public Key Hash to Contract ===")
  console.log("Hash being registered:", googlePublicKeyHash)
  const sendOptions = await getSendOptions(deployer)
  const call = emailRegistry
    .withWallet(deployer)
    .methods.update_google_public_key_hash(googlePublicKeyHash)
  const tx = call.send({ ...sendOptions })
  const txHash = await tx.getTxHash()
  return {
    txHash,
  }
}

export const getSendOptions = async (account: AccountWallet) => {
  const nonce = Fr.random()

  const sendOptions: SendMethodOptions = {
    fee: {
      gasSettings: GasSettings.default({
        maxFeesPerGas: await account.getCurrentBaseFees(),
      }),
      paymentMethod: new NoFeePaymentMethod(),
    },
    nonce: nonce,
    cancellable: true,
  }

  return sendOptions
}
//he hashes the aud and the sud together with no salt to get an account id.
//i do not see this being useful.
//for us this should be the hashed email?
//this does not seem to be neede.

// const getAccountIdFromJwt = async (jwtDecoded: any) => {
//   const { Fr } = await import("@aztec/bb.js")
//   const salt = Fr.ZERO
//   const accountId = (
//     await pedersenHash([
//       ...noirPackBytes(
//         utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.sub)), JWT_SUB_MAX_LEN, 0),
//       ),
//       ...noirPackBytes(
//         utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.aud)), JWT_AUD_MAX_LEN, 0),
//       ),
//       salt,
//     ])
//   ).toString() as `0x${string}`

//   return { accountId, salt: salt.toString() as `0x${string}` }
// }

// const toNoirNonce = (nonce: string) => Array.from(Bytes.fromString(nonce))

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
  const encoded = encoder.encode(email) // Encode the email
  const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
  return fixedArray
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}
