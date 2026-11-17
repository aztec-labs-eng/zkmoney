import { Network } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import { resolvePredicateConfig } from "../../src/core/services/screening/predicateConfig"

const complete = {
  VITE_PREDICATE_API_KEY: "key",
  VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
  VITE_PREDICATE_CHAIN: "sepolia",
}
const { VITE_PREDICATE_API_KEY: _key, ...keyless } = complete

describe("resolvePredicateConfig", () => {
  it.each([
    ["unset, on sandbox", {}, Network.SANDBOX],
    ["unset, on testnet", {}, Network.TESTNET],
    [
      "disabled despite a complete config",
      { ...complete, VITE_PREDICATE_DISABLED: "true" },
      Network.TESTNET,
    ],
    [
      "chain and base URL alone, from a committed env file",
      {
        VITE_PREDICATE_CHAIN: "sepolia",
        VITE_PREDICATE_BASE_URL: "https://staging.api.predicate.io",
      },
      Network.TESTNET,
    ],
  ])("is off when %s", (_case, env, network) => {
    expect(resolvePredicateConfig(env, network)).toBeUndefined()
  })

  it.each([
    [
      "the complete triple, on the same-origin proxy",
      complete,
      Network.TESTNET,
      {
        apiKey: "key",
        verificationHash: "x-managed-policy-abc",
        chain: "sepolia",
        baseUrl: "/svc/predicate",
      },
    ],
    [
      "hash and chain, key-less: the proxy owns the key",
      keyless,
      Network.TESTNET,
      {
        apiKey: undefined,
        verificationHash: "x-managed-policy-abc",
        chain: "sepolia",
        baseUrl: "/svc/predicate",
      },
    ],
    [
      "a staging base URL",
      { ...complete, VITE_PREDICATE_BASE_URL: "https://staging.api.predicate.io" },
      Network.TESTNET,
      {
        apiKey: "key",
        verificationHash: "x-managed-policy-abc",
        chain: "sepolia",
        baseUrl: "https://staging.api.predicate.io",
      },
    ],
    [
      "the complete triple, on mainnet",
      complete,
      Network.MAINNET,
      {
        apiKey: "key",
        verificationHash: "x-managed-policy-abc",
        chain: "sepolia",
        baseUrl: "/svc/predicate",
      },
    ],
    [
      "key-less on mainnet",
      { ...keyless, VITE_PREDICATE_CHAIN: "ethereum" },
      Network.MAINNET,
      {
        apiKey: undefined,
        verificationHash: "x-managed-policy-abc",
        chain: "ethereum",
        baseUrl: "/svc/predicate",
      },
    ],
  ])("arms on %s", (_case, env, network, config) => {
    expect(resolvePredicateConfig(env, network)).toEqual(config)
  })

  it.each([
    ["mainnet unscreened", {}, Network.MAINNET, /requires L1 address screening/],
    [
      "the disable switch on mainnet",
      { ...complete, VITE_PREDICATE_DISABLED: "true" },
      Network.MAINNET,
      /not valid on mainnet/,
    ],
    [
      "a key without a hash",
      { VITE_PREDICATE_API_KEY: "key" },
      Network.SANDBOX,
      /Partial Predicate/,
    ],
    [
      "a hash without a chain",
      { ...complete, VITE_PREDICATE_CHAIN: undefined },
      Network.SANDBOX,
      /Partial Predicate/,
    ],
  ])("refuses %s", (_case, env, network, refusal) => {
    expect(() => resolvePredicateConfig(env, network)).toThrow(refusal)
  })
})
