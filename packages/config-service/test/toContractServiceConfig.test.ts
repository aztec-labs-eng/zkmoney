import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { ContractServiceConfig } from "@obsidion/core/types"
import { parseConfigProfile } from "../src/schema.js"
import { toContractServiceConfig } from "../src/toContractServiceConfig.js"
import { ConfigProfileError, resolveVersion } from "../src/client.js"
import { stagingDoc } from "./fixture.js"

const parsed = () => parseConfigProfile(stagingDoc())

describe("toContractServiceConfig", () => {
  it("maps the live version onto the snapshot shape", () => {
    const doc = parsed()
    // Assigning to the core type is the alignment guarantee; typecheck:test is what enforces it.
    const config: ContractServiceConfig = toContractServiceConfig(doc)

    const live = resolveVersion(doc).version
    expect(config.network).toBe(Network.TESTNET)
    expect(config.l1.factory).toBe(live.contracts.accountFactory!.address)
    expect(config.contracts.oidcKeyRegistry?.address).toBe(live.contracts.oidcKeyRegistry!.address)
  })

  it("renames the oxide stack key to the version the overlay expects", () => {
    const doc = parsed()
    const config = toContractServiceConfig(doc)
    const live = resolveVersion(doc).version
    expect(config.oxide?.version).toBe(live.oxide.stack)
    expect(config.oxide?.manifestUrl).toBe(live.oxide.manifestUrl)
  })

  it("translates alphaAccount to its ContractName and drops keys the wallet has none for", () => {
    const config = toContractServiceConfig(parsed())
    expect(config.contracts.obsidionAccountAlpha?.classId).toMatch(/^0x[0-9a-f]{64}$/)
    expect("alphaAccount" in config.contracts).toBe(false)
    // adminAccount is a deploy-side identity, not a wallet contract.
    expect("adminAccount" in config.contracts).toBe(false)
  })

  it("drops a contract key no ContractName covers", () => {
    const doc = stagingDoc()
    doc.versions["0.0.2"].contracts.somethingLater = { classId: "0x" + "7".repeat(64) }
    const config = toContractServiceConfig(parseConfigProfile(doc))
    expect("somethingLater" in config.contracts).toBe(false)
    // The rest of the version still maps.
    expect(config.contracts.sponsorFPC?.classId).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("keeps L1 entries out of the snapshot's contracts map", () => {
    // Two ways an L1 entry could reach the loop: an unmapped name (stealthPortal, from the
    // fixture) and a KNOWN name carrying an L1 shape — only the shape check catches the latter.
    const doc = stagingDoc()
    doc.versions["0.0.2"].contracts.sponsorFPC = { address: "0x64196a10ae4ceff9d44b40e254c039e6dd9740e9" }
    const config = toContractServiceConfig(parseConfigProfile(doc))
    expect("stealthPortal" in config.contracts).toBe(false)
    expect("sponsorFPC" in config.contracts).toBe(false)
    expect("accountFactory" in config.contracts).toBe(false)
  })

  it("rejects a profile whose version lacks an L1 accountFactory", () => {
    // The schema enforces this on parse; the mapper guards hand-built objects on its own.
    const codeOf = (fn: () => unknown): string => {
      try {
        fn()
      } catch (e) {
        if (e instanceof ConfigProfileError) return e.code
        throw e
      }
      throw new Error("expected rejection")
    }

    const missing = stagingDoc()
    delete missing.versions["0.0.2"].contracts.accountFactory
    expect(() => toContractServiceConfig(missing)).toThrow(/accountFactory/)
    expect(codeOf(() => toContractServiceConfig(missing))).toBe("INVALID_PROFILE")

    const wrongLayer = stagingDoc()
    wrongLayer.versions["0.0.2"].contracts.accountFactory = { classId: "0x" + "2".repeat(64) }
    expect(() => toContractServiceConfig(wrongLayer)).toThrow(/accountFactory/)
    expect(codeOf(() => toContractServiceConfig(wrongLayer))).toBe("INVALID_PROFILE")
  })

  it("carries per-contract meta through untouched", () => {
    const raw = stagingDoc()
    const config = toContractServiceConfig(parseConfigProfile(raw))
    expect(config.contracts.claimFpc?.meta?.policyManifest).toEqual(
      raw.versions["0.0.2"].contracts.claimFpc.meta.policyManifest,
    )
  })

  it("keeps a class-only contract addressless rather than inventing an address", () => {
    const config = toContractServiceConfig(parsed())
    expect(config.contracts.paylinkDirect?.classId).toMatch(/^0x[0-9a-f]{64}$/)
    expect(config.contracts.paylinkDirect?.address).toBeUndefined()
  })

  it("omits expectedGitSha when the version's pointer carries none", () => {
    const config = toContractServiceConfig(parsed(), "0.0.1")
    expect(config.oxide?.version).toBe("v5")
    expect("expectedGitSha" in config.oxide!).toBe(false)
  })

  it("maps a requested version, and rejects one the profile has no entry for", () => {
    const config = toContractServiceConfig(parsed(), "0.0.1")
    expect(config.contracts.claimFpc).toBeUndefined()
    expect(() => toContractServiceConfig(parsed(), "no-such-version")).toThrow(ConfigProfileError)
  })
})
