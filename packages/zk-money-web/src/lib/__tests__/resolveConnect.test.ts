import { describe, it, expect, vi } from "vitest"
import { resolveConnect, type ResolveConnectDeps } from "../resolveConnect"
import { HandshakeDecodeError, type HandshakeInlinePacket } from "../handshakeInlineCodec"

const ADDR = "0x3333333333333333333333333333333333333333"
const NETWORK = "testnet"

function packet(over: Partial<HandshakeInlinePacket> = {}): HandshakeInlinePacket {
  return {
    version: "1.0:testnet",
    kind: "handshake",
    xmtpHandle: "0x1111111111111111111111111111111111111111",
    uuid: "01234567-89ab-4def-8123-456789abcdef",
    ...over,
  }
}

function depsDecoding(p: HandshakeInlinePacket): ResolveConnectDeps {
  return { decodeInline: vi.fn().mockReturnValue(p) }
}

function depsThrowing(): ResolveConnectDeps {
  return {
    decodeInline: vi.fn(() => {
      throw new HandshakeDecodeError()
    }),
  }
}

function resolve(deps: ResolveConnectDeps, isRequest = false) {
  return resolveConnect({ packet: "TOKEN", isRequest, network: NETWORK }, deps)
}

describe("resolveConnect (name-less inline decode)", () => {
  it("valid packet with stealthAddress + chain match -> embedded", () => {
    expect(resolve(depsDecoding(packet({ stealthAddress: ADDR })))).toEqual({
      kind: "embedded",
      stealthAddress: ADDR,
    })
  })

  it("valid packet, no stealthAddress -> download", () => {
    expect(resolve(depsDecoding(packet()))).toEqual({ kind: "download" })
  })

  it("valid packet, unsupported chain -> download", () => {
    expect(resolve(depsDecoding(packet({ version: "1.0:mainnet", stealthAddress: ADDR })))).toEqual({
      kind: "download",
    })
  })

  it("decode failure -> error (retriable)", () => {
    expect(resolve(depsThrowing())).toEqual({ kind: "error" })
  })

  it("passes the raw fragment token through to decodeInline", () => {
    const deps = depsDecoding(packet({ stealthAddress: ADDR }))
    resolve(deps)
    expect(deps.decodeInline).toHaveBeenCalledWith("TOKEN")
  })

  it("never produces a 'used' or 'gateway' outcome", () => {
    const results = [
      resolve(depsDecoding(packet({ stealthAddress: ADDR }))),
      resolve(depsDecoding(packet())),
      resolve(depsThrowing()),
    ]
    for (const r of results) {
      expect(r.kind).not.toBe("used")
      expect(r.kind).not.toBe("gateway")
    }
  })
})
