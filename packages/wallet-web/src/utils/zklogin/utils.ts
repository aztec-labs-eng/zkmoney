import type { Fr } from "@aztec/bb.js"
import { utils } from "@shield-labs/utils"
import { Base64, Bytes } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"

export const HOSTED_SERVICE_URL = "https://zklogin.shield-labs.xyz"
const JWT_NONCE_LEN = 64

export const sendSubHashToBackend = async (
  emailHash: string | bigint,
  subHash: string | bigint,
) => {
  try {
    // Convert to hex strings if they are BigInts
    const emailHashHex = typeof emailHash === "bigint" ? "0x" + emailHash.toString(16) : emailHash
    const subHashHex = typeof subHash === "bigint" ? "0x" + subHash.toString(16) : subHash

    const response = await fetch(
      `${import.meta.env.VITE_BACKEND_URL}/api/email-registry/store-mapping`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ emailHash: emailHashHex, subHash: subHashHex }),
      },
    )

    if (!response.ok) {
      throw new Error("Failed to store mapping in backend")
    }
  } catch (error) {
    console.error("Failed to store mapping in backend:", error)
    throw error
  }
}

export const getSubHashFromBackend = async (emailHash: bigint | string): Promise<string> => {
  try {
    // Convert emailHash to 0x-prefixed hex string
    const emailHashHex =
      typeof emailHash === "bigint"
        ? "0x" + emailHash.toString(16)
        : emailHash.toString().toLowerCase().startsWith("0x")
        ? emailHash.toString().toLowerCase()
        : "0x" + emailHash.toString().toLowerCase()

    console.log("Looking up subHash for emailHash:", emailHashHex)

    const response = await fetch(
      `${import.meta.env.VITE_BACKEND_URL}/api/email-registry/get-sub-hash/${emailHashHex}`,
    )

    if (!response.ok) {
      throw new Error("Failed to retrieve subHash")
    }

    const data = await response.json()
    return data.subHash
  } catch (error) {
    console.error("Failed to retrieve subHash:", error)
    throw error
  }
}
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
