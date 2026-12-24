import { describe, expect, it } from "vitest"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"

import {
  requireManifestFactory,
  validateFactoryOnChain,
  type FactoryChainReader,
} from "../src/accountFactory.js"

const FACTORY = "0x4cdcb56943088919e881f8d00a6db9083ef3b788"
const IMPLEMENTATION = "0x1111111111111111111111111111111111111111"
const OTHER = "0x2222222222222222222222222222222222222222"
const PROBE = "0x00000000000000000000000000000000000000ff"

/** A healthy reader: factory + implementation carry code, derivation agrees. */
function healthyClient(overrides: Partial<FactoryChainReader> = {}): FactoryChainReader {
  return {
    getChainId: async () => 1,
    getCode: async () => "0x6001" as `0x${string}`,
    readContract: async ({ functionName, address }) => {
      if (functionName === "implementation") return IMPLEMENTATION as `0x${string}`
      return predictAccountAddressLocally(address, PROBE)
    },
    ...overrides,
  }
}

describe("requireManifestFactory", () => {
  it("returns a well-formed non-zero manifest factory", () => {
    expect(requireManifestFactory(FACTORY)).toBe(FACTORY)
  })

  it("rejects an absent factory naming the ownership gate", () => {
    expect(() => requireManifestFactory(undefined)).toThrow(/oxide owns the factory/)
  })

  it("rejects the zero placeholder mainnet ships today", () => {
    expect(() => requireManifestFactory("0x" + "0".repeat(40))).toThrow(/stays blocked/)
  })

  it("rejects a malformed address", () => {
    expect(() => requireManifestFactory("0x1234")).toThrow(/accountFactory/)
  })
})

describe("validateFactoryOnChain", () => {
  it("returns the implementation of a factory with code, implementation code, and matching derivation", async () => {
    await expect(validateFactoryOnChain(healthyClient(), FACTORY, 1)).resolves.toBe(IMPLEMENTATION)
  })

  it("accepts sepolia for a testnet tier and 31337 for sandbox", async () => {
    const sepolia = healthyClient({ getChainId: async () => 11155111 })
    await expect(validateFactoryOnChain(sepolia, FACTORY, 11155111)).resolves.toBe(IMPLEMENTATION)
    const anvil = healthyClient({ getChainId: async () => 31337 })
    await expect(validateFactoryOnChain(anvil, FACTORY, 31337)).resolves.toBe(IMPLEMENTATION)
  })

  it("refuses an RPC serving a different chain than the tier declares", async () => {
    const client = healthyClient({ getChainId: async () => 11155111 })
    await expect(validateFactoryOnChain(client, FACTORY, 1)).rejects.toThrow(/declares 1/)
  })

  it('refuses a factory with no code — undefined and the raw "0x" encoding alike', async () => {
    const absent = healthyClient({ getCode: async () => undefined })
    await expect(validateFactoryOnChain(absent, FACTORY, 1)).rejects.toThrow(/reports no code/)
    const raw = healthyClient({ getCode: async () => "0x" as `0x${string}` })
    await expect(validateFactoryOnChain(raw, FACTORY, 1)).rejects.toThrow(/reports no code/)
  })

  it('refuses an implementation with no code — undefined and the raw "0x" encoding alike', async () => {
    for (const empty of [undefined, "0x" as `0x${string}`]) {
      const client = healthyClient({
        getCode: async ({ address }) =>
          address.toLowerCase() === IMPLEMENTATION ? empty : ("0x6001" as `0x${string}`),
      })
      await expect(validateFactoryOnChain(client, FACTORY, 1)).rejects.toThrow(
        /implementation .* no code/,
      )
    }
  })

  it("refuses a derivation mismatch", async () => {
    const client = healthyClient({
      readContract: async ({ functionName }) =>
        functionName === "implementation"
          ? (IMPLEMENTATION as `0x${string}`)
          : (OTHER as `0x${string}`),
    })
    await expect(validateFactoryOnChain(client, FACTORY, 1)).rejects.toThrow(/derivation mismatch/)
  })

  it("propagates an RPC fault instead of skipping validation", async () => {
    const client = healthyClient({
      getCode: async () => {
        throw new Error("rpc unavailable")
      },
    })
    await expect(validateFactoryOnChain(client, FACTORY, 1)).rejects.toThrow(/rpc unavailable/)
  })
})
