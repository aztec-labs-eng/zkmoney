import { describe, expect, it } from "vitest"
import {
  type BhttpRequest,
  type BhttpResponse,
  type GatewayKey,
  type KeyConfig,
  decapsulateRequest,
  decodeRequest,
  decodeResponse,
  deriveGatewayKey,
  encapsulateRequest,
  encodeRequest,
  encodeResponse,
  generateGatewayKey,
  parseKeyConfigs,
  selectKeyConfig,
  serializeKeyConfigs,
} from "../src/index.js"
import { hex, toHex } from "./hex.js"

const code = (c: string) => expect.objectContaining({ code: c })

const request: BhttpRequest = {
  method: "POST",
  scheme: "https",
  authority: "node.example",
  path: "/",
  headers: [["content-type", "application/json"]],
  content: new TextEncoder().encode('{"jsonrpc":"2.0","method":"node_getBlockNumber","id":1}'),
  trailers: [],
}
const response: BhttpResponse = {
  status: 200,
  headers: [["content-type", "application/json"]],
  content: new TextEncoder().encode('{"jsonrpc":"2.0","result":"0x2a","id":1}'),
  trailers: [],
}

/** What the client sees after fetching the gateway's `application/ohttp-keys`. */
const clientConfig = (keys: readonly GatewayKey[]): KeyConfig =>
  selectKeyConfig(parseKeyConfigs(serializeKeyConfigs(keys.map((k) => k.config))))

describe("client and gateway", () => {
  it("carry a request and its one response end to end", async () => {
    const key = await generateGatewayKey(7)
    const sent = await encapsulateRequest(clientConfig([key]), encodeRequest(request))
    const opened = await decapsulateRequest([key], sent.encapsulated)
    expect(opened.keyId).toBe(7)
    expect(decodeRequest(opened.request)).toEqual(request)
    const sealed = await opened.sealResponse(encodeResponse(response))
    expect(decodeResponse(await sent.openResponse(sealed))).toEqual(response)
    await expect(opened.sealResponse(encodeResponse(response))).rejects.toThrow(
      code("response.alreadySealed"),
    )
  })

  it("select the gateway key by key id during rotation", async () => {
    const oldKey = await generateGatewayKey(1)
    const newKey = await generateGatewayKey(2)
    const sent = await encapsulateRequest(clientConfig([newKey]), encodeRequest(request))
    expect((await decapsulateRequest([oldKey, newKey], sent.encapsulated)).keyId).toBe(2)
  })

  it.each([
    ["a key id that does not fit a byte", () => generateGatewayKey(256)],
    ["a seed shorter than 32 bytes", () => deriveGatewayKey(1, new Uint8Array(31))],
    ["a seed longer than 65535 bytes", () => deriveGatewayKey(1, new Uint8Array(0x10000))],
  ])("refuse %s", async (_, make) => {
    await expect(make()).rejects.toThrow(code("keyConfig.malformed"))
  })

  // RFC 9180 A.3.1: DHKEM(P-256, HKDF-SHA256) DeriveKeyPair.
  it.each([
    [
      "ikmR",
      "668b37171f1072f3cf12ea8a236a45df23fc13b82af3609ad1e354f6ef817550",
      `04fe8c19ce0905191ebc298a9245792531f26f0cece2460639e8bc39cb7f70
       6a826a779b4cf969b8a0e539c7f62fb3d30ad6aa8f80e30f1d128aafd68a2ce72ea0`,
    ],
    [
      "ikmE",
      "4270e54ffd08d79d5928020af4686d8f6b7d35dbe470265f1f5aa22816ce860e",
      `04a92719c6195d5085104f469a8b9814d5838ff72b60501e2c4466e5e67b32
       5ac98536d7b61a1af4b78e5b7f951c0900be863c403ce65c9bfcb9382657222d18c4`,
    ],
  ])("derive the RFC 9180 key from %s and open requests sealed to it", async (_, ikm, pk) => {
    const key = await deriveGatewayKey(3, hex(ikm))
    expect(toHex(key.config.publicKey)).toBe(toHex(hex(pk)))
    const sent = await encapsulateRequest(clientConfig([key]), encodeRequest(request))
    expect(decodeRequest((await decapsulateRequest([key], sent.encapsulated)).request)).toEqual(
      request,
    )
  })

  it("keep a private key that cannot be exported", async () => {
    const keys = [await generateGatewayKey(1), await deriveGatewayKey(2, new Uint8Array(32))]
    for (const { keyPair } of keys) {
      expect(keyPair.privateKey.extractable).toBe(false)
      await expect(crypto.subtle.exportKey("pkcs8", keyPair.privateKey)).rejects.toThrow()
    }
  })

  it("seal each request differently", async () => {
    const key = await generateGatewayKey(1)
    const body = encodeRequest(request)
    const [x, y] = await Promise.all([1, 2].map(() => encapsulateRequest(key.config, body)))
    expect(x!.encapsulated).not.toEqual(y!.encapsulated)
  })
})

describe("gateway refusals", () => {
  it.each([
    ["truncated header", (m: Uint8Array) => m.subarray(0, 5), "request.malformed"],
    ["truncated enc", (m: Uint8Array) => m.subarray(0, 40), "request.malformed"],
    ["missing tag", (m: Uint8Array) => m.subarray(0, 7 + 65 + 15), "request.malformed"],
    ["wrong key id", (m: Uint8Array) => flip(m, 0, 0x01), "request.unknownKey"],
    ["wrong KEM id", (m: Uint8Array) => flip(m, 2, 0x30), "request.unknownKey"],
    ["unsupported KDF", (m: Uint8Array) => flip(m, 4, 0x02), "request.unsupportedSuite"],
    ["unsupported AEAD", (m: Uint8Array) => flip(m, 6, 0x02), "request.unsupportedSuite"],
    ["tampered enc", (m: Uint8Array) => flip(m, 20, 0x01), "request.openFailed"],
    ["tampered ciphertext", (m: Uint8Array) => flip(m, m.length - 1, 0x01), "request.openFailed"],
    [
      "dropped ciphertext byte",
      (m: Uint8Array) => m.subarray(0, m.length - 1),
      "request.openFailed",
    ],
  ])("%s", async (_, mutate, expected) => {
    const key = await generateGatewayKey(4)
    const sent = await encapsulateRequest(key.config, encodeRequest(request))
    await expect(decapsulateRequest([key], mutate(sent.encapsulated))).rejects.toThrow(
      code(expected),
    )
  })

  it("refuses a request when it holds no keys", async () => {
    const key = await generateGatewayKey(4)
    const sent = await encapsulateRequest(key.config, encodeRequest(request))
    await expect(decapsulateRequest([], sent.encapsulated)).rejects.toThrow(
      code("request.unknownKey"),
    )
  })

  it("refuses two keys with the same key id and KEM", async () => {
    const [a, b] = await Promise.all([generateGatewayKey(1), generateGatewayKey(1)])
    const sent = await encapsulateRequest(a.config, encodeRequest(request))
    await expect(decapsulateRequest([a, b], sent.encapsulated)).rejects.toThrow(
      code("keyConfig.malformed"),
    )
  })

  it("refuses a request sealed to another gateway key with the same key id", async () => {
    const [a, b] = await Promise.all([generateGatewayKey(1), generateGatewayKey(1)])
    const sent = await encapsulateRequest(a.config, encodeRequest(request))
    await expect(decapsulateRequest([b], sent.encapsulated)).rejects.toThrow(
      code("request.openFailed"),
    )
  })
})

describe("client refusals", () => {
  it.each([
    ["truncated", (m: Uint8Array) => m.subarray(0, 31), "response.malformed"],
    ["tampered nonce", (m: Uint8Array) => flip(m, 0, 0x01), "response.openFailed"],
    ["tampered ciphertext", (m: Uint8Array) => flip(m, m.length - 1, 0x01), "response.openFailed"],
  ])("%s response", async (_, mutate, expected) => {
    const key = await generateGatewayKey(5)
    const sent = await encapsulateRequest(key.config, encodeRequest(request))
    const opened = await decapsulateRequest([key], sent.encapsulated)
    const sealed = await opened.sealResponse(encodeResponse(response))
    await expect(sent.openResponse(mutate(sealed))).rejects.toThrow(code(expected))
  })

  it("refuses a response sealed for another request", async () => {
    const key = await generateGatewayKey(5)
    const body = encodeRequest(request)
    const [first, second] = await Promise.all(
      [1, 2].map(() => encapsulateRequest(key.config, body)),
    )
    const opened = await decapsulateRequest([key], first!.encapsulated)
    const sealed = await opened.sealResponse(encodeResponse(response))
    await expect(second!.openResponse(sealed)).rejects.toThrow(code("response.openFailed"))
  })

  it("refuses to seal to a config without the package's suite", async () => {
    const { config } = await generateGatewayKey(1)
    const x25519 = { ...config, kemId: 0x0020, publicKey: new Uint8Array(32) }
    const chacha = { ...config, algorithms: [{ kdfId: 1, aeadId: 3 }] }
    for (const c of [x25519, chacha]) {
      await expect(encapsulateRequest(c, encodeRequest(request))).rejects.toThrow(
        code("keyConfig.unsupported"),
      )
    }
  })

  it.each([
    ["a key id above 255", { keyId: 257 }],
    ["a negative key id", { keyId: -1 }],
    ["a short public key", { publicKey: new Uint8Array(64) }],
  ])("refuses to seal to a config with %s", async (_, change) => {
    const { config } = await generateGatewayKey(1)
    await expect(
      encapsulateRequest({ ...config, ...change }, encodeRequest(request)),
    ).rejects.toThrow(code("keyConfig.malformed"))
  })

  it("refuses a P-256 config whose public key is not a curve point", async () => {
    const { config } = await generateGatewayKey(1)
    const bad = { ...config, publicKey: new Uint8Array(65).fill(4) }
    await expect(encapsulateRequest(bad, encodeRequest(request))).rejects.toThrow(
      code("keyConfig.malformed"),
    )
  })
})

function flip(bytes: Uint8Array, at: number, mask: number): Uint8Array {
  const out = bytes.slice()
  out[at] = out[at]! ^ mask
  return out
}
