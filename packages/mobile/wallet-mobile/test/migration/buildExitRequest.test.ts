import { describe, expect, it } from "vitest"
import { buildExitBundleRequest, type ExitRequestInputs } from "@/migration/buildExitRequest"
import type { GenerationManifestEntry } from "@obsidion/core/types"

const FROZEN: GenerationManifestEntry = {
  version: 3702081260,
  status: "frozen",
  nodeUrl: "http://localhost:8080",
  portalAddress: "0x" + "aa".repeat(20),
  erc20Address: "0x" + "ee".repeat(20),
  bundleAsset: "exit-v4",
}

function inputs(over: Partial<ExitRequestInputs> = {}): ExitRequestInputs {
  return {
    frozen: FROZEN,
    l2TokenAddress: "0x" + "55".repeat(32),
    secretKey: "0x" + "11".repeat(32),
    signingKey: "22".repeat(32),
    accountAddress: "0x" + "33".repeat(32),
    teeSecretKey: "0x" + "44".repeat(32),
    l1Recipient: "0x" + "bb".repeat(20),
    nodeUrl: "http://localhost:8080",
    l1RpcUrl: "http://localhost:8545",
    l1ChainId: 31337,
    ...over,
  }
}

describe("buildExitBundleRequest", () => {
  it("assembles a well-formed exit-request", () => {
    const r = buildExitBundleRequest(inputs())
    expect(r.type).toBe("exit-request")
    expect(r.protocolVersion).toBe(4)
    expect(r.processorTip).toBe("0")
    expect(r.l1ChainId).toBe(31337)
  })

  it("sources portal + rollup version from the frozen entry (not injected)", () => {
    const r = buildExitBundleRequest(inputs())
    expect(r.rollupVersion).toBe(String(FROZEN.version))
    expect(r.portalAddress).toBe(FROZEN.portalAddress)
  })

  it("rejects a non-frozen (canonical) entry", () => {
    const canonical: GenerationManifestEntry = { version: 5, status: "canonical" }
    expect(() => buildExitBundleRequest(inputs({ frozen: canonical }))).toThrow(/not frozen/)
  })

  it("throws on a missing key rather than emitting an empty field", () => {
    expect(() => buildExitBundleRequest(inputs({ secretKey: "" }))).toThrow(/missing secretKey/)
  })

  it("throws when the frozen entry carries no portal address", () => {
    const noPortal = { ...FROZEN, portalAddress: undefined }
    expect(() => buildExitBundleRequest(inputs({ frozen: noPortal }))).toThrow(/missing portalAddress/)
  })

  it("preserves key prefixes verbatim (signingKey bare, secret/tee 0x)", () => {
    const r = buildExitBundleRequest(inputs())
    expect(r.signingKey.startsWith("0x")).toBe(false)
    expect(r.secretKey.startsWith("0x")).toBe(true)
    expect(r.teeSecretKey.startsWith("0x")).toBe(true)
  })
})
