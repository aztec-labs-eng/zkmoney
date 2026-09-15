// @vitest-environment node
/**
 * What the wallet does with an invoice link before it signs: refuse another chain's, and read the
 * proofs back over the link's own capability rather than any credential of the mailbox's.
 */
import { describe, expect, it, vi, beforeEach } from "vitest"

const payment = vi.hoisted(() => ({
  send: vi.fn(),
  check: vi.fn(),
  terms: vi.fn(),
  node: vi.fn(),
  swapLeg: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    payInvoiceEscrowSponsored = payment.send
  },
  checkInvoiceHandoff: payment.check,
  invoiceTermsFor: payment.terms,
  createNode: payment.node,
  invoiceSwapLeg: payment.swapLeg,
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  swapRecoveryAddress: vi.fn(async () => "0x3333333333333333333333333333333333333333"),
}))

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    network: "sandbox",
    nodeUrl: "http://localhost:8080",
    nodeApiKey: "wallet-gateway-key",
  }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: vi.fn(),
  l1PublicClient: vi.fn(),
  requireTupleField: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: vi.fn() }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: vi.fn(),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))

import {
  assertSameNetwork,
  InvoiceLinkRefused,
  readHandoff,
  payInvoiceFromLink,
  resolveHandoff,
  type ServedHandoff,
} from "../src/features/invoice/invoicePayFlow"
import type { InvoiceHandoffLink } from "@obsidion/sdk"
import { decodeInvoicePayment, type InvoiceClientHandoffLink } from "@obsidion/sdk"
import { getAuthService } from "../src/platform/auth/useAuthenticator"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../src/config/oxideTuple"
import { claimSponsorContext } from "../src/features/onboarding/claimSponsorship"
import type { SponsoredPaylinkDeps } from "../src/features/paylink/sponsoredPaylink"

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
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    )
    await expect(readHandoff(link("sandbox"))).rejects.toThrow(/expired or was already used/)
  })
})

describe("reading a local extension handoff", () => {
  const client = (): InvoiceClientHandoffLink => ({
    v: 2,
    network: { name: "sandbox", nodeUrl: "http://localhost:8080" },
    invoice: { intentId: "intent", dkimKeyHash: "1" },
    transferId: "tr",
    expiresAt: Date.now() + 60000,
    proofs: { origin: `chrome-extension://${"a".repeat(32)}`, id: "ref", token: "cap" },
    show: {
      payeeDomain: "supplier.example",
      destination: { iban: "GB123" },
      invoiced: { value: "1.00", currency: "GBP" },
      deposit: { amount: "2", currency: "usdc", chain: "ethereum", toAddress: "0xabc" },
    },
  })
  const fragment = (link: InvoiceClientHandoffLink) => Buffer.from(JSON.stringify(link)).toString("base64url")
  beforeEach(() => vi.unstubAllGlobals())
  it("reads PDF capsules from the installed extension without contacting the service", async () => {
    const original = client(),
      encoded = fragment(original)
    const served = {
      fragment: encoded,
      invoice: { pageRootCount: 2, capsules: [{ slot: 65536, fields: ["1"] }] },
      payout: {},
    }
    const sendMessage = vi.fn((_id, _request, cb) => cb({ value: served }))
    const fetchMock = vi.fn()
    vi.stubGlobal("chrome", { runtime: { sendMessage } })
    vi.stubGlobal("fetch", fetchMock)
    expect(await readHandoff(decodeInvoicePayment(encoded))).toEqual(served)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledWith(
      "a".repeat(32),
      { type: "INVOICE_HANDOFF_READ", id: "ref", token: "cap" },
      expect.any(Function),
    )
  })
  it("refuses a modified link even with a valid local capability", async () => {
    const original = client()
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: (_id: unknown, _request: unknown, cb: (v: unknown) => void) =>
          cb({ value: { fragment: fragment(original) } }),
      },
    })
    const edited = structuredClone(original)
    edited.show.payeeDomain = "other.example"
    await expect(readHandoff(decodeInvoicePayment(fragment(edited)))).rejects.toThrow("differs from the payment")
  })
  it("explains when the extension is unavailable", async () => {
    await expect(readHandoff(client())).rejects.toThrow("Chrome profile")
  })
  it("refuses expired transfers before any network read or passkey request", async () => {
    const expired = client()
    expired.expiresAt = Date.now() - 1
    await expect(resolveHandoff(expired, {} as ServedHandoff)).rejects.toThrow("expired")
  })
  it("refuses the incomplete PDF format before a passkey or transaction", async () => {
    await expect(resolveHandoff(client(), { invoice: { format: "pdf-bound-v1" } } as ServedHandoff)).rejects.toThrow(
      "full-file binding",
    )
  })
  it.each([
    [{ pageRootCount: 1 }, /full-file binding/],
    [{ format: "pdf-bound-v3" }, /one to four/],
    [{ format: "pdf-bound-v3", pageRootCount: 0 }, /one to four/],
    [{ format: "pdf-bound-v3", pageRootCount: 5 }, /one to four/],
  ])("refuses an incomplete PDF handoff before network reads (case %#)", async (invoice, message) => {
    await expect(resolveHandoff(client(), { invoice } as ServedHandoff)).rejects.toThrow(message)
    expect(payment.node).not.toHaveBeenCalled()
  })
  it("uses the selected RPC and refuses a different rollup without forwarding the wallet API key", async () => {
    const selected = client()
    selected.network.nodeUrl = "https://selected.testnet.example/"
    payment.node.mockImplementation((url: string) => ({
      getNodeInfo: async () => ({
        l1ChainId: 11155111,
        rollupVersion: 5,
        l1ContractAddresses: {
          rollupAddress: url === selected.network.nodeUrl ? "other" : "wallet",
        },
      }),
    }))
    await expect(resolveHandoff(selected, {} as ServedHandoff)).rejects.toThrow("different rollups")
    expect(payment.node).toHaveBeenCalledWith("http://localhost:8080", "wallet-gateway-key")
    expect(payment.node).toHaveBeenCalledWith(selected.network.nodeUrl)
  })
})

describe("paying the handoff", () => {
  const secret = { secret: "wallet key" }
  const getSecretKey = vi.fn()
  const fetchMock = vi.fn()
  const deps = { account: { getAddress: () => "payer" } } as unknown as SponsoredPaylinkDeps
  const served: ServedHandoff = {
    invoice: {
      now: "100",
      leafCount: 1,
      format: "pdf-bound-v3",
      pageRootCount: 2,
      dkim: ["dkim"],
      candidates: ["candidate"],
      capsules: [{ slot: 1, fields: ["leaf"] }],
    },
    payout: { publicInputs: ["input"], proofFields: ["proof"], vk: { fields: ["key"] } },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(new Response("{}"))
    // The passkey ceremony belongs to the screen; the flow only reads the session it left.
    getSecretKey.mockResolvedValue(secret)
    vi.mocked(getAuthService).mockReturnValue({ getSecretKey } as never)
    vi.mocked(getOxideTuple).mockResolvedValue({} as never)
    vi.mocked(requireTupleField).mockReturnValue("portal")
    vi.mocked(l1PublicClient).mockReturnValue({
      readContract: async ({ functionName }: { functionName: string }) => (functionName === "$frozen" ? false : 0n),
    } as never)
    vi.mocked(claimSponsorContext).mockResolvedValue({ fpcAddress: "fpc", policy: {} } as never)
    payment.check.mockResolvedValue("deposit")
    payment.terms.mockReturnValue({ payer: "payer", funded: 120n })
    payment.swapLeg.mockResolvedValue({
      swap: { recovery: 1n },
      swapBroadcast: { call: "broadcast" },
    })
    payment.send.mockResolvedValue({ txHash: "0xabc", escrowAddress: { toString: () => "escrow" } })
  })

  it("submits the proofs once and reports the transaction", async () => {
    const result = await payInvoiceFromLink({ deps, link: link("sandbox"), served })
    expect(result).toEqual({ txHash: "0xabc", escrowAddress: "escrow" })
    expect(payment.send).toHaveBeenCalledTimes(1)
    expect(payment.swapLeg).toHaveBeenCalledWith(
      expect.objectContaining({
        terms: { payer: "payer", funded: 120n },
        depositAddress: "deposit",
        recovery: "0x3333333333333333333333333333333333333333",
      }),
    )
    expect(payment.send).toHaveBeenCalledWith(
      {
        terms: { payer: "payer", funded: 120n },
        masterSecret: secret,
        invoice: { ...served.invoice, now: 100n },
        payout: served.payout,
        swap: { recovery: 1n },
        swapBroadcast: { call: "broadcast" },
      },
      expect.anything(),
      expect.objectContaining({ operationId: expect.any(String) }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8065/handoff/ref/sent",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-obsidion-handoff-token": "cap" }),
        body: JSON.stringify(result),
      }),
    )
  })

  it("reads no secret when the payment checks fail", async () => {
    payment.check.mockRejectedValueOnce(new Error("another account"))
    await expect(payInvoiceFromLink({ deps, link: link("sandbox"), served })).rejects.toThrow("another account")
    expect(getSecretKey).not.toHaveBeenCalled()
    expect(payment.send).not.toHaveBeenCalled()
  })

  it("refuses a locked session before any funds move", async () => {
    getSecretKey.mockResolvedValueOnce(null)
    await expect(payInvoiceFromLink({ deps, link: link("sandbox"), served })).rejects.toThrow(/Unlock the wallet/)
    expect(payment.send).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("does not report a transaction when signing or submission fails", async () => {
    payment.send.mockRejectedValueOnce(new Error("signature refused"))
    await expect(payInvoiceFromLink({ deps, link: link("sandbox"), served })).rejects.toThrow("signature refused")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns the recorded transaction without paying again", async () => {
    const sent = { txHash: "0x123", escrowAddress: "escrow" }
    expect(await payInvoiceFromLink({ deps, link: link("sandbox"), served: { ...served, sent } })).toEqual(sent)
    expect(getSecretKey).not.toHaveBeenCalled()
    expect(payment.send).not.toHaveBeenCalled()
  })

  it("keeps a successful payment successful if reporting back fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    expect(await payInvoiceFromLink({ deps, link: link("sandbox"), served })).toEqual({
      txHash: "0xabc",
      escrowAddress: "escrow",
    })
    expect(payment.send).toHaveBeenCalledTimes(1)
  })
})
