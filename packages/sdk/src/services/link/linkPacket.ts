/**
 * The packet a link's fragment carries: an integer-keyed CBOR map whose key 1 is its format, in
 * base64url. The readers throw on anything else; each codec turns that into one opaque error.
 */
import { decode as cborDecode } from "cbor-x"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer } from "buffer"

export const LINK_KEY_FORMAT = 1

// Spelled out: the browser Buffer polyfill has no "base64url" encoding.
export function bytesToBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

export function base64UrlToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64"))
}

export const isPositiveInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0

/** `bytes` as a packet of `format`. The size is checked before the CBOR decoder runs. */
export function decodeLinkMap(
  bytes: Uint8Array,
  format: number,
  maxBytes: number,
): Map<number, unknown> {
  if (bytes.length === 0 || bytes.length > maxBytes) throw new Error("size")
  const m: unknown = cborDecode(bytes)
  if (!(m instanceof Map)) throw new Error("shape")
  if (m.get(LINK_KEY_FORMAT) !== format) throw new Error("format")
  return m as Map<number, unknown>
}

export function readField(m: Map<number, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== Fr.SIZE_IN_BYTES) throw new Error("field")
  return Fr.fromBuffer(Buffer.from(v))
}

export function readPositiveInt(m: Map<number, unknown>, key: number): number {
  const v = m.get(key)
  if (!isPositiveInt(v)) throw new Error("int")
  return v
}
