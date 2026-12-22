import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import {
  type Address,
  type Hex,
  bytesToHex,
  concat,
  hexToBytes,
  keccak256,
  stringToHex,
} from "viem"

import { credentialIdToMetadata, metadataToCredentialId } from "./oxideWebAuthn"

export const PASSKEY_ENVELOPE_VERSION = 0x01
export const PASSKEY_ENVELOPE_BYTES = 62

const NONCE_BYTES = 12
const MASTER_KEY_BYTES = 32
const PRF_BYTES = 32
const KEK_INFO = new TextEncoder().encode("zk.money/passkey-envelope/v1")

const SLOT_BYTE: Record<PrfSlot, number> = { first: 0x00, second: 0x01 }

const METADATA_VERSION: Hex = "0x01"
const CREDENTIAL_ID_TAG = stringToHex("oxide.passkey.credential-id.v1")
const METADATA_PREFIX_BYTES = 33

const MIN_CREDENTIAL_ID_BYTES = 16
const MAX_CREDENTIAL_ID_BYTES = 1023

export type PasskeyEnvelopeFailure = "version" | "decrypt" | "unverified"

export const envelopeUnopened = (reason: PasskeyEnvelopeFailure): WalletError =>
  new WalletError("passkey.envelopeUnopened", `passkey envelope: ${reason}`, { data: { reason } })

export interface SealMasterKeyInput {
  masterKey: Uint8Array
  prfOutput: Uint8Array
  slot: PrfSlot
  account: Address
  credentialId: string
}

export interface OpenMasterKeyInput {
  envelope: Uint8Array
  prf: { first?: Uint8Array; second?: Uint8Array }
  account: Address
  credentialId: string
}

export async function sealMasterKey(input: SealMasterKeyInput): Promise<Uint8Array> {
  expectLength("masterKey", input.masterKey, MASTER_KEY_BYTES)
  expectLength("prfOutput", input.prfOutput, PRF_BYTES)
  if (!(input.slot in SLOT_BYTE))
    throw new WalletError("invariant", `sealMasterKey: unknown slot ${input.slot}`)
  const aad = additionalData(input.account, input.credentialId)
  const key = await keyEncryptionKey(input.prfOutput)
  const nonce = subtle().getRandomValues(new Uint8Array(NONCE_BYTES))
  const sealed = new Uint8Array(
    await subtle().subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad },
      key,
      input.masterKey,
    ),
  )
  const envelope = new Uint8Array(PASSKEY_ENVELOPE_BYTES)
  envelope[0] = PASSKEY_ENVELOPE_VERSION
  envelope[1] = SLOT_BYTE[input.slot]
  envelope.set(nonce, 2)
  envelope.set(sealed, 2 + NONCE_BYTES)
  return envelope
}

export async function openMasterKey(input: OpenMasterKeyInput): Promise<Uint8Array> {
  const headerSlot = envelopeSlot(input.envelope)
  const otherSlot: PrfSlot = headerSlot === "first" ? "second" : "first"
  const tries = [input.prf[headerSlot], input.prf[otherSlot]].filter(
    (prf): prf is Uint8Array => prf !== undefined,
  )
  for (const prf of tries) expectLength("prf", prf, PRF_BYTES)
  const aad = additionalData(input.account, input.credentialId)
  const nonce = input.envelope.subarray(2, 2 + NONCE_BYTES)
  const sealed = input.envelope.subarray(2 + NONCE_BYTES)
  for (const prf of tries) {
    const key = await keyEncryptionKey(prf)
    const opened = await bestEffort(
      "unknown",
      subtle().subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key, sealed),
    )
    if (opened) return new Uint8Array(opened)
  }
  throw envelopeUnopened("decrypt")
}

export function envelopeSlot(envelope: Uint8Array): PrfSlot {
  if (envelope.length !== PASSKEY_ENVELOPE_BYTES || envelope[0] !== PASSKEY_ENVELOPE_VERSION) {
    throw envelopeUnopened("version")
  }
  if (envelope[1] === SLOT_BYTE.first) return "first"
  if (envelope[1] === SLOT_BYTE.second) return "second"
  throw envelopeUnopened("version")
}

export function credentialIdHash(credentialId: string): Hex {
  return keccak256(concat([CREDENTIAL_ID_TAG, credentialIdToMetadata(credentialId)]))
}

export type ParsedKeyMetadata =
  | { kind: "credential-id"; credentialId: string }
  | {
      kind: "envelope-prefixed"
      credentialIdHash: Hex
      envelope: Uint8Array
      credentialId?: string
    }
  | { kind: "unknown" }

export function parseKeyMetadata(metadata: Hex): ParsedKeyMetadata {
  const bytes = hexToBytes(metadata)
  const prefixed = splitPasskeyMetadata(bytes)
  if (prefixed) return prefixed
  if (bytes.length >= MIN_CREDENTIAL_ID_BYTES && bytes.length <= MAX_CREDENTIAL_ID_BYTES) {
    return { kind: "credential-id", credentialId: metadataToCredentialId(bytesToHex(bytes)) }
  }
  return { kind: "unknown" }
}

export function matchKind(metadata: Hex, credentialId: string): "raw" | "hash" | undefined {
  if (metadata.toLowerCase() === credentialIdToMetadata(credentialId)) return "raw"
  const parsed = parseKeyMetadata(metadata)
  if (
    parsed.kind === "envelope-prefixed" &&
    parsed.credentialIdHash === credentialIdHash(credentialId)
  ) {
    return "hash"
  }
  return undefined
}

function splitPasskeyMetadata(
  bytes: Uint8Array,
): Extract<ParsedKeyMetadata, { kind: "envelope-prefixed" }> | undefined {
  if (
    bytes.length < METADATA_PREFIX_BYTES ||
    bytesToHex(bytes.subarray(0, 1)) !== METADATA_VERSION
  ) {
    return undefined
  }
  const credentialIdHash = bytesToHex(bytes.subarray(1, METADATA_PREFIX_BYTES))
  const payload = bytes.slice(METADATA_PREFIX_BYTES)
  if (payload.length < PASSKEY_ENVELOPE_BYTES) {
    return { kind: "envelope-prefixed", credentialIdHash, envelope: payload }
  }
  const envelope = payload.slice(0, PASSKEY_ENVELOPE_BYTES)
  const tail = bytesToHex(payload.subarray(PASSKEY_ENVELOPE_BYTES))
  const tailBytes = payload.length - PASSKEY_ENVELOPE_BYTES
  const appended =
    tailBytes >= MIN_CREDENTIAL_ID_BYTES &&
    tailBytes <= MAX_CREDENTIAL_ID_BYTES &&
    keccak256(concat([CREDENTIAL_ID_TAG, tail])) === credentialIdHash
  return {
    kind: "envelope-prefixed",
    credentialIdHash,
    envelope,
    ...(appended ? { credentialId: metadataToCredentialId(tail) } : {}),
  }
}

function additionalData(account: Address, credentialId: string): Uint8Array {
  const accountBytes = hexToBytes(account)
  if (accountBytes.length !== 20) {
    throw new WalletError(
      "invariant",
      `passkeyEnvelope: account must be 20 bytes, got ${accountBytes.length}`,
    )
  }
  return concatBytes(accountBytes, hexToBytes(credentialIdToMetadata(credentialId)))
}

async function keyEncryptionKey(prfOutput: Uint8Array): Promise<CryptoKey> {
  const { subtle: s } = subtle()
  const ikm = await s.importKey("raw", prfOutput, "HKDF", false, ["deriveBits"])
  const bits = await s.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: KEK_INFO },
    ikm,
    256,
  )
  return s.importKey("raw", bits, "AES-GCM", false, ["encrypt", "decrypt"])
}

function subtle(): Crypto {
  const c = globalThis.crypto
  if (!c?.subtle)
    throw new WalletError(
      "passkey.cryptoUnavailable",
      "passkeyEnvelope: crypto.subtle is unavailable",
    )
  return c
}

function expectLength(name: string, bytes: Uint8Array, length: number): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new WalletError("invariant", `passkeyEnvelope: ${name} must be ${length} bytes`)
  }
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}
