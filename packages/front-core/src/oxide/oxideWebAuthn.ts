import { p256 } from "@noble/curves/p256"
import { type Hex, bytesToHex } from "viem"
import type { R1PublicKeyArg, WebAuthnAuthArg } from "@obsidion/l1-contracts/account.js"

import { WalletError } from "../engine/errors"
import { bytes32 } from "./oxideAccountKeys"

export interface PasskeySignResult {
  signature: string
  webauthn: {
    authenticatorData: string
    clientDataJSON: string
    challengeIndex: number
    typeIndex: number
  }
}

function lowS(s: bigint): bigint {
  const n = p256.CURVE.n
  return s > n / 2n ? n - s : s
}

export function pubkeyHexFrom(x: Buffer, y: Buffer): string {
  return `0x${Buffer.concat([x, y]).toString("hex")}`
}

export function pubkeyToR1KeyArg(pubkeyHex: string): R1PublicKeyArg {
  const raw = pubkeyHex.startsWith("0x") ? pubkeyHex.slice(2) : pubkeyHex
  if (raw.length !== 128) {
    throw new WalletError(
      "invariant",
      `pubkeyToR1KeyArg: expected a 64-byte (x‖y) passkey key, got ${raw.length / 2} bytes`,
    )
  }
  return { qx: `0x${raw.slice(0, 64)}`, qy: `0x${raw.slice(64, 128)}` }
}

export function toWebAuthnAuthArg(result: PasskeySignResult): WebAuthnAuthArg {
  const raw = result.signature.startsWith("0x") ? result.signature.slice(2) : result.signature
  if (raw.length !== 128) {
    throw new WalletError(
      "passkey.responseMalformed",
      `toWebAuthnAuthArg: expected a 64-byte (r‖s) signature, got ${raw.length / 2} bytes`,
    )
  }
  const r = BigInt(`0x${raw.slice(0, 64)}`)
  const s = lowS(BigInt(`0x${raw.slice(64, 128)}`))
  return {
    r: bytes32(r),
    s: bytes32(s),
    challengeIndex: BigInt(result.webauthn.challengeIndex),
    typeIndex: BigInt(result.webauthn.typeIndex),
    authenticatorData: result.webauthn.authenticatorData as Hex,
    clientDataJSON: result.webauthn.clientDataJSON,
  }
}

export function credentialIdToMetadata(credentialId: string): Hex {
  if (credentialId.length === 0 || !/^[A-Za-z0-9_-]+$/.test(credentialId)) {
    throw new WalletError("invariant", "credentialIdToMetadata: not a base64url string")
  }
  let b64 = credentialId.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="
  return bytesToHex(Uint8Array.from(Buffer.from(b64, "base64")))
}

export function metadataToCredentialId(metadata: Hex): string {
  const raw = metadata.startsWith("0x") ? metadata.slice(2) : undefined
  if (!raw || raw.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new WalletError("invariant", "metadataToCredentialId: not a non-empty 0x-hex byte string")
  }
  return Buffer.from(raw, "hex")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}
