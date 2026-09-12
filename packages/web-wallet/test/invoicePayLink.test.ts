// @vitest-environment node
/**
 * What the wallet does with an invoice link before it signs: refuse another chain's, and read the
 * proofs back over the link's own capability rather than any credential of the mailbox's.
 */
import { describe, expect, it, vi, beforeEach } from "vitest"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: vi.fn(),
  l1PublicClient: vi.fn(),
  requireTupleField: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: vi.fn() }))
vi.mock("../src/features/onboarding/accountSetup", () => ({
  claimSponsorContext: vi.fn(),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))

import {
  assertSameNetwork,
  InvoiceLinkRefused,
  readHandoff,
} from "../src/features/invoice/invoicePayFlow"
import type { InvoiceHandoffLink } from "@obsidion/sdk"

const link = (name: string): InvoiceHandoffLink =>
  ({
    v: 1,
    network: { name, nodeUrl: "http://localhost:8080" },
    proofs: { origin: "http://localhost:8065", id: "ref", token: "cap" },
  } as InvoiceHandoffLink)

const config = { network: "sandbox" } as never

describe("the chain a link is payable on", () => {
  it("accepts a link minted on the wallet's own network", () => {
    expect(() => assertSameNetwork(link("sandbox"), config)).not.toThrow()
  })

  /** The escrow binds one chain id and rollup version, so paying elsewhere reaches no money. */
  it("refuses a link from another network, naming both", () => {
    expect(() => assertSameNetwork(link("mainnet"), config)).toThrow(InvoiceLinkRefused)
    expect(() => assertSameNetwork(link("mainnet"), config)).toThrow(/mainnet.*sandbox/s)
  })
})

describe("reading the proofs back", () => {
  beforeEach(() => vi.unstubAllGlobals())

  it("presents the link's capability in a header, never in the path", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ payout: {} }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    await readHandoff(link("sandbox"))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("http://localhost:8065/handoff/ref")
    expect((init.headers as Record<string, string>)["x-obsidion-handoff-token"]).toBe("cap")
    expect(url).not.toContain("cap")
  })

  it("reads an expired or spent handoff as a link that can no longer be paid", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })))
    await expect(readHandoff(link("sandbox"))).rejects.toThrow(/expired or was already used/)
  })
})
