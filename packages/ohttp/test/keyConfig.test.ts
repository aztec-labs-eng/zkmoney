import { describe, expect, it } from "vitest"
import {
  type KeyConfig,
  parseKeyConfigs,
  selectKeyConfig,
  serializeKeyConfig,
  serializeKeyConfigs,
} from "../src/keyConfig.js"
import { hex } from "./hex.js"

const code = (c: string) => expect.objectContaining({ code: c })

// RFC 9180 A.3.1 pkRm.
const P256_KEY = hex(`
  04fe8c19ce0905191ebc298a9245792531f26f0cece2460639e8bc39cb7f70
  6a826a779b4cf969b8a0e539c7f62fb3d30ad6aa8f80e30f1d128aafd68a2ce72ea0`)

const p256: KeyConfig = {
  keyId: 9,
  kemId: 0x0010,
  publicKey: P256_KEY,
  algorithms: [
    { kdfId: 1, aeadId: 3 },
    { kdfId: 1, aeadId: 1 },
  ],
}
const x25519: KeyConfig = {
  keyId: 1,
  kemId: 0x0020,
  publicKey: new Uint8Array(32),
  algorithms: [{ kdfId: 1, aeadId: 1 }],
}

const framed = (config: Uint8Array) =>
  Uint8Array.of(config.length >> 8, config.length & 0xff, ...config)

const flip = (bytes: Uint8Array, at: number) => bytes.map((b, i) => (i === at ? b ^ 1 : b))

describe("application/ohttp-keys", () => {
  it("round-trips a list and selects the P-256/AES-128-GCM config", () => {
    const list = parseKeyConfigs(serializeKeyConfigs([x25519, p256]))
    expect(list).toEqual([x25519, p256])
    expect(selectKeyConfig(list)).toEqual(p256)
  })

  it("drops a config with an unregistered KEM but keeps the rest", () => {
    const unknown = hex("05 abcd 0102 0004 00010001")
    const bytes = Uint8Array.of(...framed(unknown), ...serializeKeyConfigs([p256]))
    expect(parseKeyConfigs(bytes)).toEqual([p256])
  })

  it("refuses a list with no P-256/AES-128-GCM config", () => {
    expect(() =>
      selectKeyConfig([x25519, { ...p256, algorithms: [{ kdfId: 1, aeadId: 3 }] }]),
    ).toThrow(code("keyConfig.unsupported"))
    expect(() => selectKeyConfig([])).toThrow(code("keyConfig.unsupported"))
  })

  const config = serializeKeyConfig(p256)
  it.each([
    ["an empty list", new Uint8Array(0)],
    ["a truncated length prefix", Uint8Array.of(0)],
    ["a length past the end", Uint8Array.of(0, config.length + 1, ...config)],
    ["a truncated public key", framed(config.subarray(0, 40))],
    ["a truncated algorithm list", framed(config.subarray(0, config.length - 2))],
    ["an empty algorithm list", framed(Uint8Array.of(...config.subarray(0, 68), 0, 0))],
    [
      "an algorithm list of odd length",
      framed(Uint8Array.of(...config.subarray(0, 68), 0, 2, 0, 1)),
    ],
    ["trailing bytes inside a config", framed(Uint8Array.of(...config, 0))],
    [
      "a bad config after a good one",
      Uint8Array.of(...framed(config), ...framed(config.subarray(0, 10))),
    ],
    ["a P-256 key off the curve", framed(flip(config, 67))],
    ["a P-256 key without the uncompressed prefix", framed(flip(config, 3))],
    [
      "two configs with the same key id and KEM",
      Uint8Array.of(...framed(config), ...framed(config)),
    ],
  ])("refuses %s", (_, bytes) => {
    expect(() => parseKeyConfigs(bytes)).toThrow(code("keyConfig.malformed"))
  })

  it("refuses to serialize a config it cannot encode", () => {
    for (const bad of [
      { ...p256, keyId: 256 },
      { ...p256, publicKey: new Uint8Array(64) },
      { ...p256, publicKey: new Uint8Array(65).fill(4) },
      { ...p256, algorithms: [] },
      { ...p256, algorithms: [{ kdfId: 0x10000, aeadId: 1 }] },
    ]) {
      expect(() => serializeKeyConfig(bad)).toThrow(code("keyConfig.malformed"))
    }
    expect(() => serializeKeyConfigs([])).toThrow(code("keyConfig.malformed"))
    expect(() => serializeKeyConfigs([p256, { ...p256, publicKey: new Uint8Array(65) }])).toThrow(
      code("keyConfig.malformed"),
    )
    expect(serializeKeyConfigs([p256, { ...p256, keyId: 10 }]).length).toBeGreaterThan(0)
  })

  it("serializes a config only while its length fits the list's u16 prefix", () => {
    // A P-256 config is 70 + 4n bytes: 65534 at n = 16366, 65538 at n = 16367.
    const withAlgorithms = (n: number) => ({
      ...p256,
      algorithms: Array.from({ length: n }, () => ({ kdfId: 1, aeadId: 1 })),
    })
    expect(parseKeyConfigs(serializeKeyConfigs([withAlgorithms(16366)]))).toHaveLength(1)
    expect(() => serializeKeyConfigs([withAlgorithms(16367)])).toThrow(code("keyConfig.malformed"))
  })
})
