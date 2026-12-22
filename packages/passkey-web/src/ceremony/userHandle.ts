import { WalletError } from "@obsidion/core/errors"

const SEPARATOR = 0x00
const RANDOM_BYTES = 16
const TAIL_VERSION = 0x01
const TAIL_BYTES = 6 + RANDOM_BYTES
const UNKNOWN_BYTE = 0xff
export const MAX_VERSION_COMPONENT = UNKNOWN_BYTE - 1
const MAX_HANDLE_BYTES = 64
export const MAX_USER_HANDLE_NAME_BYTES = MAX_HANDLE_BYTES - 1 - TAIL_BYTES

export type CreationContext =
  | "unknown"
  | "ios_app"
  | "ios_browser"
  | "android_browser"
  | "phone_other"
  | "mac_local"
  | "mac_qr"
  | "mac_key"
  | "windows_local"
  | "windows_qr"
  | "windows_key"
  | "laptop_other_local"
  | "laptop_other_qr"
  | "laptop_other_key"

const CONTEXT_BYTES: Readonly<Record<CreationContext, number>> = {
  unknown: 0x00,
  ios_app: 0x01,
  ios_browser: 0x02,
  android_browser: 0x03,
  phone_other: 0x04,
  mac_local: 0x10,
  mac_qr: 0x11,
  mac_key: 0x12,
  windows_local: 0x20,
  windows_qr: 0x21,
  windows_key: 0x22,
  laptop_other_local: 0x30,
  laptop_other_qr: 0x31,
  laptop_other_key: 0x32,
}

export type Chip = "unknown" | "arm" | "x86"

const CHIP_BYTES: Readonly<Record<Chip, number>> = { unknown: 0x00, arm: 0x01, x86: 0x02 }

const byValue = <T extends string>(table: Readonly<Record<T, number>>): ReadonlyMap<number, T> =>
  new Map((Object.entries(table) as [T, number][]).map(([name, byte]) => [byte, name]))

const CONTEXT_NAMES = byValue(CONTEXT_BYTES)
const CHIP_NAMES = byValue(CHIP_BYTES)

export type HandleOsVersion = { major?: number; minor?: number; patch?: number }

export type UserHandleProvenance = {
  context: CreationContext
  osVersion: HandleOsVersion
  chip: Chip
}

export const UNKNOWN_PROVENANCE: UserHandleProvenance = Object.freeze({
  context: "unknown",
  osVersion: Object.freeze({}),
  chip: "unknown",
})

const componentByte = (value: number | undefined): number =>
  value !== undefined && Number.isInteger(value) && value >= 0 && value <= MAX_VERSION_COMPONENT
    ? value
    : UNKNOWN_BYTE

export function encodeUserHandle(
  name: string,
  provenance: UserHandleProvenance = UNKNOWN_PROVENANCE,
): Uint8Array {
  const encoded = new TextEncoder().encode(name)
  if (encoded.length === 0 || encoded.length > MAX_USER_HANDLE_NAME_BYTES) {
    throw new WalletError(
      "invariant",
      `passkey user name must be 1 to ${MAX_USER_HANDLE_NAME_BYTES} bytes`,
    )
  }
  const handle = new Uint8Array(encoded.length + 1 + TAIL_BYTES)
  handle.set(encoded, 0)
  let at = encoded.length
  handle[at++] = SEPARATOR
  handle[at++] = TAIL_VERSION
  handle[at++] = CONTEXT_BYTES[provenance.context] ?? CONTEXT_BYTES.unknown
  handle[at++] = componentByte(provenance.osVersion.major)
  handle[at++] = componentByte(provenance.osVersion.minor)
  handle[at++] = componentByte(provenance.osVersion.patch)
  handle[at++] = CHIP_BYTES[provenance.chip] ?? CHIP_BYTES.unknown
  crypto.getRandomValues(handle.subarray(at))
  return handle
}

export function decodeUserHandle(handle: Uint8Array | undefined): string | undefined {
  if (!handle) return undefined
  const end = handle.indexOf(SEPARATOR)
  if (end <= 0) return undefined
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(handle.subarray(0, end))
  } catch {
    return undefined
  }
}

export function decodeUserHandleProvenance(
  handle: Uint8Array | undefined,
): UserHandleProvenance | undefined {
  if (!handle) return undefined
  const end = handle.indexOf(SEPARATOR)
  if (end <= 0 || end > MAX_USER_HANDLE_NAME_BYTES) return undefined
  if (decodeUserHandle(handle) === undefined) return undefined
  const tail = handle.subarray(end + 1)
  if (tail.length !== TAIL_BYTES || tail[0] !== TAIL_VERSION) return undefined
  const context = CONTEXT_NAMES.get(tail[1]!)
  const chip = CHIP_NAMES.get(tail[5]!)
  if (!context || !chip) return undefined
  const osVersion: HandleOsVersion = {}
  if (tail[2] !== UNKNOWN_BYTE) osVersion.major = tail[2]
  if (tail[3] !== UNKNOWN_BYTE) osVersion.minor = tail[3]
  if (tail[4] !== UNKNOWN_BYTE) osVersion.patch = tail[4]
  return { context, osVersion, chip }
}
