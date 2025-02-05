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
} from "./utils.js"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"

const JWT_HEADER_MAX_LEN = 256
const JWT_PAYLOAD_JSON_MAX_LEN = 768
const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 256
const EMAIL_LEN = 64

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

  const publicKey = await publicKeyRegistry.getPublicKeyByKid(jwtDecoded.header.kid)
  console.log("publicKey", publicKey)

  const jwt_iat = jwtDecoded.payload.iat
  console.log("jwt_iat", jwt_iat)

  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)
  console.log("jwtDecoded.payload.nonce", jwtDecoded.payload.nonce)
  console.log("jwt_nonce", jwt_nonce)

  const email = jwtDecoded.payload.email
  console.log("email", email)

  //   const aud = jwtDecoded.payload.aud
  //   const aud_bytes = utils.arrayPadEnd(Array.from(Bytes.fromString(aud)), JWT_AUD_MAX_LEN, 0)
  //   console.log("aud_bytes", aud_bytes)

  const emailBytes = emailToFixedByteArray(email)
  console.log("emailBytes", emailBytes)

  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    jwt_iat, //im not sure if this is useful for us. does the chain have any concept of the time?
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
  // decodedCredential: any,
  input: any, //TODO: add the type
  emailRegistryAddress: AztecAddress,
) => {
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

  const call = emailRegistry.withWallet(account).methods.new_add_email(input)
  const tx = call.send({ ...sendOptions })
  const txHash = await tx.getTxHash()

  // Return the request for the user to sign
  return {
    txHash,
  }
}

//he hashes the aud and the sud together with no salt to get an account id.
//i do not see this being useful.
//for us this should be the hashed email?
//this does not seem to be neede.

const getAccountIdFromJwt = async (jwtDecoded: any) => {
  const { Fr } = await import("@aztec/bb.js")
  const salt = Fr.ZERO
  const accountId = (
    await pedersenHash([
      ...noirPackBytes(
        utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.sub)), JWT_SUB_MAX_LEN, 0),
      ),
      ...noirPackBytes(
        utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.aud)), JWT_AUD_MAX_LEN, 0),
      ),
      salt,
    ])
  ).toString() as `0x${string}`

  return { accountId, salt: salt.toString() as `0x${string}` }
}

const toNoirNonce = (nonce: string) => Array.from(Bytes.fromString(nonce))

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
