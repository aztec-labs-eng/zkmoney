/**
 * The mainnet factory address exists in two in-repo places — the pin the deploy binds ClaimFPC and
 * the published profile to, and the registry record the wallet runtime resolves at onboarding.
 * They must name the same contract: a divergence sponsors accounts nobody deploys through.
 */
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { MAINNET_ACCOUNT_FACTORY } from "@obsidion/core/constants"

const registry = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../address-registry/deployed-contracts.json"),
    "utf8",
  ),
)

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Every mainnet l1Addresses value a reader could land on. ContractService takes the version's own
 * over the legacy top-level one with `??`, so ANY non-nullish value decides the answer — a
 * malformed one shadows the valid fallback rather than deferring to it.
 */
const mainnetValues = (): [string, unknown][] => [
  ...Object.entries(registry)
    .filter(([key, slot]) => key !== "l1Addresses" && isObject(slot))
    .flatMap(([key, slot]) => {
      const value = (slot as Record<string, any>).l1Addresses?.mainnet
      return value == null ? [] : ([[`${key}.l1Addresses.mainnet`, value]] as [string, unknown][])
    }),
  ...(registry.l1Addresses?.mainnet == null
    ? []
    : ([["l1Addresses.mainnet", registry.l1Addresses.mainnet]] as [string, unknown][])),
]

describe("mainnet account factory pin", () => {
  it("is a well-formed, non-zero L1 address", () => {
    expect(MAINNET_ACCOUNT_FACTORY).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(BigInt(MAINNET_ACCOUNT_FACTORY)).not.toBe(0n)
  })

  it("is recorded in the registry the runtime reads", () => {
    expect(mainnetValues().length).toBeGreaterThan(0)
  })

  it("matches the factory in every mainnet block — malformed, blank or missing included", () => {
    for (const [where, value] of mainnetValues()) {
      if (!isObject(value)) {
        throw new Error(`${where} is not an address object: ${JSON.stringify(value)}`)
      }
      expect(`${where}.factory=${String(value.factory).toLowerCase()}`).toBe(
        `${where}.factory=${MAINNET_ACCOUNT_FACTORY.toLowerCase()}`,
      )
    }
  })
})
