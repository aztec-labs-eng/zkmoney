import { describe, it, expect, vi } from "vitest"
import { resolveConnect, type ResolveConnectDeps } from "../resolveConnect"
import type { FetchConnectResult } from "../paylinkClient"

const ADDR = "0x3333333333333333333333333333333333333333"
const NETWORK = "testnet"

function depsFor(opts: {
  fetched?: FetchConnectResult
  decrypt?: (blob: string, key: string) => Uint8Array
  payload?: unknown
}): ResolveConnectDeps {
  const fetched: FetchConnectResult = opts.fetched ?? { kind: "ok", encryptedData: "blob" }
  const decrypt =
    opts.decrypt ??
    (() => new TextEncoder().encode(JSON.stringify(opts.payload ?? { version: "1.0:testnet" })))
  return {
    fetchConnectBlob: vi.fn().mockResolvedValue(fetched),
    decryptConnectBlob: vi.fn(decrypt) as ResolveConnectDeps["decryptConnectBlob"],
  }
}

function resolve(
  deps: ResolveConnectDeps,
  over: Partial<{ hasName: boolean; isRequest: boolean }> = {},
) {
  return resolveConnect(
    {
      paylinkUrl: "https://paylink.dev.zk.money",
      handle: "h",
      key: "k",
      hasName: false,
      isRequest: false,
      network: NETWORK,
      ...over,
    },
    deps,
  )
}

describe("resolveConnect failure mapping (D1: named -> gateway, name-less -> fail closed)", () => {
  it("404 -> gateway (named) / used (name-less)", async () => {
    expect(await resolve(depsFor({ fetched: { kind: "not_found" } }), { hasName: true })).toEqual({
      kind: "gateway",
    })
    expect(await resolve(depsFor({ fetched: { kind: "not_found" } }), { hasName: false })).toEqual({
      kind: "used",
    })
  })

  it("network/server error -> gateway (named) / error (name-less)", async () => {
    const fetched: FetchConnectResult = { kind: "error", reason: "network" }
    expect(await resolve(depsFor({ fetched }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ fetched }), { hasName: false })).toEqual({ kind: "error" })
  })

  it("decrypt throw (integrity failure) -> gateway (named) / error (name-less)", async () => {
    const decrypt = () => {
      throw new Error("Connect packet authentication failed")
    }
    expect(await resolve(depsFor({ decrypt }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ decrypt }), { hasName: false })).toEqual({ kind: "error" })
  })

  it("non-JSON plaintext -> gateway (named) / error (name-less)", async () => {
    const decrypt = () => new TextEncoder().encode("not json")
    expect(await resolve(depsFor({ decrypt }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ decrypt }), { hasName: false })).toEqual({ kind: "error" })
  })

  it("schema-invalid payload -> gateway (named) / error (name-less)", async () => {
    const payload = { version: "1.0:testnet", stealthAddress: "0xnope" }
    expect(await resolve(depsFor({ payload }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ payload }), { hasName: false })).toEqual({ kind: "error" })
  })
})

describe("resolveConnect classification of valid packets", () => {
  it("/request + addr + amount -> embedded(+amount), named and name-less", async () => {
    const payload = { version: "1.0:testnet", stealthAddress: ADDR, amount: "42" }
    for (const hasName of [true, false]) {
      expect(await resolve(depsFor({ payload }), { hasName, isRequest: true })).toEqual({
        kind: "embedded",
        stealthAddress: ADDR,
        amount: "42",
      })
    }
  })

  it("/connect + addr -> gateway (named) / embedded without amount (name-less)", async () => {
    const payload = { version: "1.0:testnet", stealthAddress: ADDR, amount: "42" }
    expect(await resolve(depsFor({ payload }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ payload }), { hasName: false })).toEqual({
      kind: "embedded",
      stealthAddress: ADDR,
    })
  })

  it("valid packet, no addr -> gateway (named) / download (name-less)", async () => {
    const payload = { version: "1.0:testnet" }
    expect(await resolve(depsFor({ payload }), { hasName: true })).toEqual({ kind: "gateway" })
    expect(await resolve(depsFor({ payload }), { hasName: false })).toEqual({ kind: "download" })
  })

  it("unsupported version + addr -> gateway (named) / download (name-less)", async () => {
    const payload = { version: "2.0:testnet", stealthAddress: ADDR }
    expect(await resolve(depsFor({ payload }), { hasName: true, isRequest: true })).toEqual({
      kind: "gateway",
    })
    expect(await resolve(depsFor({ payload }), { hasName: false, isRequest: true })).toEqual({
      kind: "download",
    })
  })

  it("passes the handle and fragment key through to fetch + decrypt", async () => {
    const deps = depsFor({ payload: { version: "1.0:testnet" } })
    await resolve(deps, { hasName: false })
    expect(deps.fetchConnectBlob).toHaveBeenCalledWith({
      paylinkUrl: "https://paylink.dev.zk.money",
      handle: "h",
    })
    expect(deps.decryptConnectBlob).toHaveBeenCalledWith("blob", "k")
  })
})
