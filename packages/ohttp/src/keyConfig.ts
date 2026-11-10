import { Reader, concat, u16 } from "./bytes.js"
import { OhttpError } from "./errors.js"
import { AEAD_AES_128_GCM, KDF_HKDF_SHA256, KEM_P256_HKDF_SHA256 } from "./suite.js"

export interface SymmetricAlgorithm {
  readonly kdfId: number
  readonly aeadId: number
}

/** One gateway key configuration (RFC 9458 §3.1). */
export interface KeyConfig {
  readonly keyId: number
  readonly kemId: number
  readonly publicKey: Uint8Array
  readonly algorithms: readonly SymmetricAlgorithm[]
}

/** Npk for the registered HPKE KEMs; a config's public key length depends on its KEM. */
const PUBLIC_KEY_SIZE: ReadonlyMap<number, number> = new Map([
  [KEM_P256_HKDF_SHA256, 65],
  [0x0011, 97],
  [0x0012, 133],
  [0x0020, 32],
  [0x0021, 56],
])

// P-256 field prime and curve coefficient b (SEC 2 §2.4.2); a = -3.
const P256_P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn

/** An uncompressed P-256 point (SEC 1 §2.3.4) that lies on the curve. */
function isP256Point(key: Uint8Array): boolean {
  if (key.length !== 65 || key[0] !== 0x04) return false
  const int = (bytes: Uint8Array) => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n)
  const x = int(key.subarray(1, 33))
  const y = int(key.subarray(33))
  if (x >= P256_P || y >= P256_P) return false
  return (y * y - (x * x * x - 3n * x + P256_B)) % P256_P === 0n
}

/** A config whose KEM is not registered gives null: its key length is unknown. */
function readKeyConfig(bytes: Uint8Array): KeyConfig | null {
  const r = new Reader(bytes, "keyConfig.malformed")
  const keyId = r.u8()
  const kemId = r.u16()
  const size = PUBLIC_KEY_SIZE.get(kemId)
  if (size === undefined) return null
  const publicKey = r.take(size).slice()
  const length = r.u16()
  if (length < 4 || length % 4 !== 0) throw new OhttpError("keyConfig.malformed", "algorithms")
  const list = new Reader(r.take(length), "keyConfig.malformed")
  const algorithms: SymmetricAlgorithm[] = []
  while (list.remaining > 0) algorithms.push({ kdfId: list.u16(), aeadId: list.u16() })
  if (r.remaining !== 0) throw new OhttpError("keyConfig.malformed", "trailing bytes")
  const config = { keyId, kemId, publicKey, algorithms }
  checkKey(config)
  return config
}

/** Parses one key configuration. */
export function parseKeyConfig(bytes: Uint8Array): KeyConfig {
  const config = readKeyConfig(bytes)
  if (config === null) throw new OhttpError("keyConfig.unsupported", "unknown KEM")
  return config
}

/**
 * Refuses a key id that does not fit a byte, a public key whose length is not its KEM's Npk, or a
 * P-256 public key that is not a curve point.
 */
export function checkKey({ keyId, kemId, publicKey }: KeyConfig): void {
  const size = PUBLIC_KEY_SIZE.get(kemId)
  if (size === undefined) throw new OhttpError("keyConfig.unsupported", "unknown KEM")
  if (!isUint(keyId, 0xff)) throw new OhttpError("keyConfig.malformed", "key id")
  if (publicKey.length !== size) throw new OhttpError("keyConfig.malformed", "public key length")
  if (kemId === KEM_P256_HKDF_SHA256 && !isP256Point(publicKey)) {
    throw new OhttpError("keyConfig.malformed", "public key")
  }
}

/** Refuses two configs with the same key id and KEM: a gateway could not tell their keys apart. */
export function checkUnique(configs: readonly KeyConfig[]): void {
  const seen = new Set<number>()
  for (const { keyId, kemId } of configs) {
    const id = keyId * 0x10000 + kemId
    if (seen.has(id)) throw new OhttpError("keyConfig.malformed", "duplicate key id and KEM")
    seen.add(id)
  }
}

export function serializeKeyConfig(config: KeyConfig): Uint8Array {
  const { keyId, kemId, publicKey, algorithms } = config
  checkKey(config)
  if (algorithms.length === 0) throw new OhttpError("keyConfig.malformed", "algorithms")
  const list = algorithms.map(({ kdfId, aeadId }) => {
    if (!isUint(kdfId, 0xffff) || !isUint(aeadId, 0xffff))
      throw new OhttpError("keyConfig.malformed")
    return concat(u16(kdfId), u16(aeadId))
  })
  if (list.length * 4 > 65532) throw new OhttpError("keyConfig.malformed", "algorithms")
  return concat(Uint8Array.of(keyId), u16(kemId), publicKey, u16(list.length * 4), ...list)
}

/**
 * Parses an `application/ohttp-keys` list (RFC 9458 §3.2). Configs with an unregistered KEM are
 * dropped. Any encoding error, an off-curve P-256 key or a duplicate key id and KEM refuses the
 * whole list: a client that recovers part of a bad list could be told apart from one that does not.
 */
export function parseKeyConfigs(bytes: Uint8Array): KeyConfig[] {
  const r = new Reader(bytes, "keyConfig.malformed")
  const configs: KeyConfig[] = []
  if (r.remaining === 0) throw new OhttpError("keyConfig.malformed", "empty list")
  while (r.remaining > 0) {
    const config = readKeyConfig(r.take(r.u16()))
    if (config !== null) configs.push(config)
  }
  checkUnique(configs)
  return configs
}

/** Serializes an `application/ohttp-keys` list. Duplicate key id and KEM pairs are refused. */
export function serializeKeyConfigs(configs: readonly KeyConfig[]): Uint8Array {
  if (configs.length === 0) throw new OhttpError("keyConfig.malformed", "empty list")
  checkUnique(configs)
  return concat(
    ...configs.map((c) => {
      const bytes = serializeKeyConfig(c)
      return concat(u16(bytes.length), bytes)
    }),
  )
}

export function supportsSuite(config: KeyConfig): boolean {
  return (
    config.kemId === KEM_P256_HKDF_SHA256 &&
    config.algorithms.some((a) => a.kdfId === KDF_HKDF_SHA256 && a.aeadId === AEAD_AES_128_GCM)
  )
}

/** The first config that offers the package's suite. */
export function selectKeyConfig(configs: readonly KeyConfig[]): KeyConfig {
  const config = configs.find(supportsSuite)
  if (config === undefined)
    throw new OhttpError("keyConfig.unsupported", "no P-256/AES-128-GCM key")
  return config
}

export function isUint(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max
}
