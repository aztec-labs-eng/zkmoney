import { describe, it, expect } from "vitest"
import {
  applyRenderingPolicy,
  buildAztecFundTransfer,
  type PolicyInput,
  type BuildAztecFundTransferArgs,
} from "../../src/xmtp/index.js"

function content(overrides: Partial<BuildAztecFundTransferArgs> = {}) {
  return buildAztecFundTransfer({
    senderTag: "alice",
    noteHash: "0xabcdef0123456789",
    token: {
      address: "0x0000000000000000000000000000000000000000000000000000000000000beef",
      symbol: "USDC",
      decimals: 6,
    },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    ...overrides,
  })
}

describe("applyRenderingPolicy — text messages", () => {
  it("always renders incoming text", () => {
    const input: PolicyInput = {
      kind: "text",
      body: "hello",
      direction: "incoming",
      timestamp: 1_700_000_000_000,
      messageId: "m1",
    }
    const rendered = applyRenderingPolicy(input)
    expect(rendered).toEqual({
      kind: "text",
      body: "hello",
      direction: "incoming",
      timestamp: 1_700_000_000_000,
      messageId: "m1",
    })
  })

  it("always renders outgoing text", () => {
    const input: PolicyInput = {
      kind: "text",
      body: "my reply",
      direction: "outgoing",
      timestamp: 1_700_000_000_000,
      messageId: "m2",
    }
    const rendered = applyRenderingPolicy(input)
    expect(rendered?.kind).toBe("text")
    expect(rendered && rendered.kind === "text" && rendered.body).toBe("my reply")
  })

  it("renders empty text bodies unchanged (no policy filter on text)", () => {
    const rendered = applyRenderingPolicy({
      kind: "text",
      body: "",
      direction: "incoming",
      timestamp: 1,
      messageId: "m3",
    })
    expect(rendered?.kind).toBe("text")
  })
})

describe("applyRenderingPolicy — unknown content types", () => {
  it("drops unknown content types regardless of direction or fallback text", () => {
    const inputs: PolicyInput[] = [
      {
        kind: "unknown",
        contentTypeId: "foo.bar/baz:1.0",
        fallbackText: "Sent 1 USDC on Aztec",
        direction: "incoming",
        timestamp: 1,
        messageId: "u1",
      },
      {
        kind: "unknown",
        direction: "outgoing",
        timestamp: 2,
        messageId: "u2",
      },
    ]
    for (const input of inputs) {
      expect(applyRenderingPolicy(input)).toBeNull()
    }
  })
})

describe("applyRenderingPolicy — payment metadata", () => {
  it("renders incoming metadata when verification status is verified", () => {
    const rendered = applyRenderingPolicy({
      kind: "payment-metadata",
      content: content(),
      direction: "incoming",
      verification: { status: "verified" },
      timestamp: 42,
      messageId: "p1",
    })
    expect(rendered).toMatchObject({
      kind: "payment-metadata",
      direction: "incoming",
      messageId: "p1",
    })
    expect(rendered && rendered.kind === "payment-metadata" && rendered.content.amount).toBe(
      "1000000",
    )
  })

  it("drops incoming metadata when verification is unverified", () => {
    const rendered = applyRenderingPolicy({
      kind: "payment-metadata",
      content: content(),
      direction: "incoming",
      verification: { status: "unverified", reason: "tx not seen" },
      timestamp: 42,
      messageId: "p2",
    })
    expect(rendered).toBeNull()
  })

  it("drops incoming metadata when verification is unknown (PXE unreachable)", () => {
    const rendered = applyRenderingPolicy({
      kind: "payment-metadata",
      content: content(),
      direction: "incoming",
      verification: { status: "unknown", reason: "pxe timeout" },
      timestamp: 42,
      messageId: "p3",
    })
    expect(rendered).toBeNull()
  })

  it("renders outgoing metadata optimistically even when verification is unverified (R12)", () => {
    const rendered = applyRenderingPolicy({
      kind: "payment-metadata",
      content: content(),
      direction: "outgoing",
      verification: { status: "unverified", reason: "no PXE data yet for sender" },
      timestamp: 42,
      messageId: "p4",
    })
    expect(rendered).toMatchObject({
      kind: "payment-metadata",
      direction: "outgoing",
      messageId: "p4",
    })
  })

  it("preserves the content object reference so the UI can read all fields", () => {
    const c = content({ memo: "thanks" })
    const rendered = applyRenderingPolicy({
      kind: "payment-metadata",
      content: c,
      direction: "incoming",
      verification: { status: "verified" },
      timestamp: 1,
      messageId: "p5",
    })
    expect(rendered && rendered.kind === "payment-metadata" && rendered.content).toBe(c)
  })
})
