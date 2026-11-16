import { DhkemX25519HkdfSha256 } from "@hpke/core"
import { describe, expect, it } from "vitest"
import { decodeRequest, decodeResponse, encodeRequest, encodeResponse } from "../src/bhttp.js"
import { decapsulateWith } from "../src/decapsulate.js"
import { encapsulateWith } from "../src/encapsulate.js"
import { parseKeyConfigs, selectKeyConfig, serializeKeyConfig } from "../src/keyConfig.js"
import type { Primitives } from "../src/suite.js"
import { hex, toHex } from "./hex.js"

// RFC 9458 Appendix A. It uses DHKEM(X25519, HKDF-SHA256), which the package refuses, so the HPKE
// steps run through the internal entry points with an X25519 KEM and the appendix's randomness.
const A = {
  skR: "3c168975674b2fa8e465970b79c8dcf09f1c741626480bd4c6162fc5b6a98e1a",
  keyConfig:
    "01002031e1f05a740102115220e9af918f738674aec95f54db6e04eb705aae8e79815500080001000100010003",
  request: "00034745540568747470730b6578616d706c652e636f6d012f",
  skE: "bc51d5e930bda26589890ac7032f70ad12e4ecb37abb1b65b1256c9c48999c73",
  pkE: "4b28f881333e7c164ffc499ad9796f877f4e1051ee6d31bad19dec96c208b472",
  encRequest:
    "010020000100014b28f881333e7c164ffc499ad9796f877f4e1051ee6d31bad19dec96c208b472" +
    "6374e469135906992e1268c594d2a10c695d858c40a026e7965e7d86b83dd440b2c0185204b4d63525",
  response: "0140c8",
  responseNonce: "c789e7151fcba46158ca84b04464910d",
  encResponse: "c789e7151fcba46158ca84b04464910d86f9013e404feea014e7be4a441f234f857fbd",
}

async function appendixPrimitives(): Promise<Primitives> {
  const kem = new DhkemX25519HkdfSha256()
  const ephemeral = {
    privateKey: await kem.deserializePrivateKey(hex(A.skE)),
    publicKey: await kem.deserializePublicKey(hex(A.pkE)),
  }
  return {
    kem,
    ephemeralKey: async () => ephemeral,
    randomBytes: (length) => {
      if (length !== 16) throw new Error("the appendix fixes only the 16-byte response nonce")
      return hex(A.responseNonce)
    },
  }
}

/** The appendix's one key config, read as a one-entry `application/ohttp-keys` list. */
function appendixConfig() {
  const config = hex(A.keyConfig)
  return parseKeyConfigs(Uint8Array.of(config.length >> 8, config.length & 0xff, ...config))[0]!
}

describe("RFC 9458 Appendix A", () => {
  it("parses and re-serializes the key config, and refuses its X25519 suite", () => {
    const config = appendixConfig()
    expect(config.keyId).toBe(1)
    expect(config.kemId).toBe(0x0020)
    expect(config.algorithms).toEqual([
      { kdfId: 1, aeadId: 1 },
      { kdfId: 1, aeadId: 3 },
    ])
    expect(toHex(serializeKeyConfig(config))).toBe(A.keyConfig)
    expect(() => selectKeyConfig([config])).toThrow(
      expect.objectContaining({ code: "keyConfig.unsupported" }),
    )
  })

  it("decodes the binary request and response, and re-encodes them with the header section", () => {
    const request = decodeRequest(hex(A.request))
    expect(request).toEqual({
      method: "GET",
      scheme: "https",
      authority: "example.com",
      path: "/",
      headers: [],
      content: new Uint8Array(0),
      trailers: [],
    })
    expect(toHex(encodeRequest(request, []))).toBe(`${A.request}00`)
    const response = decodeResponse(hex(A.response))
    expect(response.status).toBe(200)
    expect(toHex(encodeResponse(response, []))).toBe(`${A.response}00`)
  })

  it("reproduces the encapsulated request and opens the encapsulated response", async () => {
    const sent = await encapsulateWith(await appendixPrimitives(), appendixConfig(), hex(A.request))
    expect(toHex(sent.encapsulated)).toBe(A.encRequest)
    expect(toHex(await sent.openResponse(hex(A.encResponse)))).toBe(A.response)
  })

  it("opens the encapsulated request and reproduces the encapsulated response", async () => {
    const primitives = await appendixPrimitives()
    const { kem } = primitives
    const config = appendixConfig()
    const key = {
      config,
      keyPair: {
        privateKey: await kem.deserializePrivateKey(hex(A.skR)),
        publicKey: await kem.deserializePublicKey(config.publicKey),
      },
    }
    const opened = await decapsulateWith(primitives, [key], hex(A.encRequest))
    expect(toHex(opened.request)).toBe(A.request)
    expect(toHex(await opened.sealResponse(hex(A.response)))).toBe(A.encResponse)
  })
})
