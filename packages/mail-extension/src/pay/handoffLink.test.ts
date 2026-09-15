/**
 * The link this page mints against the wallet's own reader.
 *
 * The extension cannot depend on `@obsidion/sdk`, so the encoder here and the decoder the wallet
 * uses are two copies of one wire format. This imports the SDK's decoder directly and asserts the
 * round trip, so a field renamed, reordered or dropped on either side fails here rather than
 * producing a link the wallet silently refuses.
 */

import { describe, expect, it } from "vitest"

import { walletOriginAdmitted, clientHandoffUrl, onWallet, walletOriginOf } from "./handoffLink"
import {
  decodeInvoiceHandoff,
  INVOICE_HANDOFF_PATH,
  INVOICE_HANDOFF_VERSION,
} from "../../../sdk/src/services/paylink/invoiceHandoffLink.js"
import { encodeHandoff, handoffUrl, type HandoffLink } from "./handoffLink"

const link = (): HandoffLink => ({
  v: INVOICE_HANDOFF_VERSION,
  network: { name: "sandbox", nodeUrl: "http://localhost:8080" },
  terms: {
    token: "0x08",
    payeeDomainHash: "0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0",
    ibanHash: "0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945",
    invoiceMinor: "28785",
    currency: "4544082",
    intentId: "intent-nordwind",
    funded: "313860000000000000000",
    swapFactory: "0x1111111111111111111111111111111111111111",
    relayerTip: "2000000000000000000",
    dkimKeyHash: "0x2",
    bridgeKeyHash: "0x1125",
  },
  transferId: "tr_1",
  proofs: { origin: "http://localhost:8065", id: "ref", token: "cap" },
  show: {
    payeeDomain: "nordwind.example",
    destination: { iban: "DE89370400440532013000" },
    invoiced: { value: "287.85", currency: "EUR" },
    deposit: {
      toAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
      amount: "313.76",
      currency: "usdc",
      chain: "ethereum",
    },
  },
})

describe("the handoff link", () => {
  it("is read back by the wallet's own decoder, field for field", () => {
    expect(decodeInvoiceHandoff(encodeHandoff(link()))).toEqual(link())
  })

  it("carries a UK pair under its own member, not flattened into an IBAN", () => {
    const pair = link()
    pair.show.destination = { ukAccount: { accountNumber: "12345678", sortCode: "12-34-56" } }
    expect(decodeInvoiceHandoff(encodeHandoff(pair))).toEqual(pair)
  })

  /** The wallet supplies the payer, so a link that named one would be naming somebody else's escrow. */
  it("carries no payer", () => {
    expect(JSON.stringify(link())).not.toContain("payer")
  })

  it("puts the payload in the fragment, where no access log reaches it", () => {
    const url = handoffUrl(link(), "http://localhost:5173")
    expect(url.startsWith(`http://localhost:5173${INVOICE_HANDOFF_PATH}#`)).toBe(true)
    expect(new URL(url).search).toBe("")
    expect(decodeInvoiceHandoff(new URL(url).hash.slice(1))).toEqual(link())
  })

  it("refuses a handoff too big to be a link", () => {
    const huge = link()
    huge.terms.intentId = "x".repeat(5000)
    expect(() => encodeHandoff(huge)).toThrow(/over what a link carries/)
  })
})

describe("the wallet origin", () => {
  it("is admitted by the manifest's match patterns, including wildcard hosts and ports", () => {
    const patterns = ["http://localhost:5173/*", "http://localhost:*/*", "https://*.zk.money/*"]
    expect(walletOriginAdmitted("http://localhost:5173", patterns)).toBe(true)
    expect(walletOriginAdmitted("http://localhost:4173", patterns)).toBe(true)
    expect(walletOriginAdmitted("https://wallet.zk.money", patterns)).toBe(true)
    expect(walletOriginAdmitted("https://zk.money", patterns)).toBe(true)
    expect(walletOriginAdmitted("https://localhost:4173", patterns)).toBe(false)
    expect(walletOriginAdmitted("https://zk.money.example", patterns)).toBe(false)
    expect(walletOriginAdmitted("http://127.0.0.1:5173", patterns)).toBe(false)
  })
  it("puts the payment link on the wallet it is given", () => {
    const link = { v: 1, x: "y" } as unknown as Parameters<typeof clientHandoffUrl>[0]
    expect(clientHandoffUrl(link, "https://wallet.example/some/path")).toMatch(/^https:\/\/wallet\.example\/invoice-pay#/)
  })
  it("moves a service-minted link onto the configured wallet, keeping its path and fragment", () => {
    expect(onWallet("https://service-wallet.example/invoice-pay#abc", "http://localhost:4173")).toBe(
      "http://localhost:4173/invoice-pay#abc",
    )
  })
  it("takes a bare wallet address and refuses one with anything after it", () => {
    expect(walletOriginOf(" https://wallet.staging.example/ ")).toBe("https://wallet.staging.example")
    expect(walletOriginOf("http://localhost:4173")).toBe("http://localhost:4173")
    // A new address pasted into the middle of the old one still parses as a URL, with the wrong host.
    expect(() => walletOriginOf("http://localhosthttps://wallet.staging.example:5173")).toThrow(/just the wallet's address/)
    expect(() => walletOriginOf("https://wallet.example/app")).toThrow(/just the wallet's address/)
    expect(() => walletOriginOf("wallet.example")).toThrow(/like https:/)
    expect(() => walletOriginOf("ftp://wallet.example")).toThrow(/http/)
  })
})
