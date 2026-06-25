import { describe, it, expect, vi, afterEach } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { PaylinkService, type PaylinkParams } from "@obsidion/sdk"
import {
  refundParamsFromRow,
  isPaylinkWithinGracePeriod,
} from "../../src/core/services/paylink/refundParamsFromRow"
import type { PaylinkTransaction } from "../../src/types"

// `refundParamsFromRow` delegates the link decode to
// `PaylinkService.parsePaylinkUrl`; the codec itself is covered by the SDK's
// own round-trip tests. Here we stub the decode to focus on the helper's
// contract: attach `taggingSecret`, pass decoded fields through, fail-soft to
// `null`. (The SDK's cbor-x byte serialization doesn't round-trip cleanly in
// this jsdom env, so a real link round-trip would test the wrong layer.)
const decodedParams = (overrides: Partial<PaylinkParams> = {}): PaylinkParams => ({
  secret: Fr.random(),
  initHash: Fr.random(),
  txHash: "0x" + "07".repeat(32),
  paylinkType: "paylinkDirect",
  amount: 5_000_000n,
  taggingPublicKey: new Point(Fr.random(), Fr.random(), false),
  ...overrides,
})

const baseRow = (overrides: Partial<PaylinkTransaction>): PaylinkTransaction =>
  ({
    action: "Pay To Email",
    emailPaymentAction: "Pay To Email",
    flavor: "direct",
    timestamp: Date.now(),
    status: "success",
    txHash: "0xrow",
    ...overrides,
  } as PaylinkTransaction)

afterEach(() => {
  vi.restoreAllMocks()
})

describe("refundParamsFromRow", () => {
  it("happy path: decodes the row's own link and attaches the tagging secret", async () => {
    const decoded = decodedParams()
    vi.spyOn(PaylinkService, "parsePaylinkUrl").mockResolvedValue(decoded)
    const taggingSecret = Fr.random()
    const row = baseRow({ paylink: "https://x/#frag", taggingSecret: taggingSecret.toString() })

    const params = await refundParamsFromRow(row)

    expect(PaylinkService.parsePaylinkUrl).toHaveBeenCalledWith("https://x/#frag")
    expect(params).not.toBeNull()
    expect(params!.secret.toString()).toBe(decoded.secret.toString())
    expect(params!.initHash.toString()).toBe(decoded.initHash.toString())
    expect(params!.paylinkType).toBe("paylinkDirect")
    expect(params!.taggingSecret).toBeDefined()
    expect(params!.taggingSecret!.toString()).toBe(taggingSecret.toString())
  })

  it("returns null when taggingSecret is missing (legacy row) without decoding", async () => {
    const spy = vi.spyOn(PaylinkService, "parsePaylinkUrl")
    const row = baseRow({ paylink: "https://x/#frag", taggingSecret: undefined })
    expect(await refundParamsFromRow(row)).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it("returns null when paylink is missing (scrubbed/cancelled row)", async () => {
    const row = baseRow({ paylink: undefined, taggingSecret: Fr.random().toString() })
    expect(await refundParamsFromRow(row)).toBeNull()
  })

  it("returns null (no throw) when the link decode throws", async () => {
    vi.spyOn(PaylinkService, "parsePaylinkUrl").mockRejectedValue(new Error("Invalid paylink link"))
    const row = baseRow({ paylink: "https://x/#garbage", taggingSecret: Fr.random().toString() })
    await expect(refundParamsFromRow(row)).resolves.toBeNull()
  })

  it("returns null (no throw) on a malformed tagging secret", async () => {
    vi.spyOn(PaylinkService, "parsePaylinkUrl").mockResolvedValue(decodedParams())
    const row = baseRow({ paylink: "https://x/#frag", taggingSecret: "not-an-fr" })
    await expect(refundParamsFromRow(row)).resolves.toBeNull()
  })
})

describe("isPaylinkWithinGracePeriod", () => {
  it("true before the claim window opens", () => {
    const row = baseRow({ fromClaimable: 1000 })
    expect(isPaylinkWithinGracePeriod(row, 500)).toBe(true)
  })

  it("false once the claim window has opened", () => {
    const row = baseRow({ fromClaimable: 1000 })
    expect(isPaylinkWithinGracePeriod(row, 1500)).toBe(false)
  })

  it("false for a legacy row missing fromClaimable", () => {
    const row = baseRow({ fromClaimable: undefined })
    expect(isPaylinkWithinGracePeriod(row, 1500)).toBe(false)
  })
})
