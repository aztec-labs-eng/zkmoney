import { utils } from "@shield-labs/utils"
import { Base64, Bytes } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"

const JWT_NONCE_LEN = 64

export function decodeJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))
  const HeaderSchema = z.object({
    kid: z.string(),
  })
  const PayloadSchema = z.object({
    aud: z.string(),
    sub: z.string(),
    iss: z.string(),
    iat: z.number(),
    nonce: z.string(),
    email: z.string(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

export function splitJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = jwt.split(".")
  assert(headerBase64Url && payloadBase64Url && signatureBase64Url, "invalid jwt")
  return [headerBase64Url, payloadBase64Url, signatureBase64Url] as const
}

export function toBoundedVec(arr: number[], maxLen: number) {
  const storage = utils.arrayPadEnd(arr, maxLen, 0)
  return { storage, len: arr.length }
}

export function noirPackBytes(arr: number[]) {
  // keep in sync with Noir
  const arrPadded = utils.arrayPadEnd(arr, (Math.floor(arr.length / 31) + 1) * 31, 0)
  const res = []
  for (let i = 0; i < arrPadded.length / 31; i++) {
    const chunk = arrPadded.slice(i * 31, i * 31 + 31)
    res.push(fieldFromBytes(chunk))
  }
  return res

  function fieldFromBytes(bytes: number[]) {
    assert(bytes.length < 32, `fieldFromBytes: N must be less than 32. Got: ${bytes.length}`)
    let asField = 0n
    let offset = 1n
    for (let i = 0; i < bytes.length; i++) {
      asField += BigInt(bytes[i]!) * offset
      offset *= 256n
    }
    return asField
  }
}

export function blockNumberToNoirNonce(blockNumber: string | number | bigint): number[] {
  console.log("blockNumberToNoirNonce", blockNumber)
  const blockStr =
    typeof blockNumber === "string" ? blockNumber.replace("0x", "") : blockNumber.toString()
  console.log("length", blockStr.length)
  const nonceBytes = Array.from(Bytes.fromString(blockStr))
  return utils.arrayPadEnd(nonceBytes, JWT_NONCE_LEN, 0)
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}

export function stringToFixedByteArray(string: string, length: number): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(length) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, length)) // Truncate if necessary
  return fixedArray
}
