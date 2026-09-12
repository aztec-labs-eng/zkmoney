/**
 * The wallet's half of an invoice handoff: the circuits' naming rules mirrored here, the link
 * codec, and the checks a payer's wallet runs before it funds anything.
 *
 * The hashes are pinned to the circuits' own published vectors rather than to this file's output,
 * so a drift between the two is a failure here instead of a claim that cannot verify.
 */

import { describe, expect, it } from "vitest"

import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

import {
  checkInvoiceHandoff,
  InvoiceHandoffRefused,
  invoiceTermsFor,
  PAYOUT_INPUT,
} from "./invoiceHandoffCheck.js"
import {
  decodeInvoiceHandoff,
  encodeInvoiceHandoff,
  InvoiceHandoffLinkError,
  invoiceHandoffUrl,
  parseInvoiceHandoffUrl,
  type InvoiceHandoffLink,
} from "./invoiceHandoffLink.js"
import {
  depositAddressFromFields,
  ibanHash,
  packCurrency,
  payeeDomainHash,
  payoutCommitment,
  payoutDestinationHash,
  ukAccountHash,
} from "./invoiceTermsNames.js"

/** `circuits/libs/dkim/src/tests.nr::payee_field_is_the_commitment_payee`. */
const PAYEE = 0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0n
/** `paylink_invoice/src/payout.nr`'s own vectors. */
const IBAN = "DE89370400440532013000"
const IBAN_HASH = 0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945n
const COMMITMENT = 0x1fc858095a00f0fab2f236bd99b654a498da19b4d783020a298bb291c03478b3n
const ADDRESS_WORDS = [
  0x61646235323966323637316431666235666135643538613034383966317830n,
  0x3438396631303234636464n,
  0n,
]
const DEPOSIT_ADDRESS = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984"

const BRIDGE_KEY = 0x1125n
const DKIM_KEY = 0x2n
/** 313.76 at the token's eighteen places. */
const SOURCE = 313_760_000_000_000_000_000n
const FUNDED = SOURCE + WITHDRAW_PROCESSOR_TIP

const link = (): InvoiceHandoffLink => ({
  v: 1,
  network: { name: "sandbox", nodeUrl: "http://localhost:8080" },
  terms: {
    token: "0x08",
    payeeDomainHash: `0x${PAYEE.toString(16)}`,
    ibanHash: `0x${IBAN_HASH.toString(16)}`,
    invoiceMinor: "28785",
    currency: packCurrency("EUR").toString(),
    intentId: "intent-nordwind",
    funded: FUNDED.toString(),
    dkimKeyHash: `0x${DKIM_KEY.toString(16)}`,
    bridgeKeyHash: `0x${BRIDGE_KEY.toString(16)}`,
  },
  transferId: "tr_1",
  proofs: { origin: "http://localhost:8065", id: "ref", token: "cap" },
  show: {
    payeeDomain: "nordwind.example",
    destination: { iban: IBAN },
    invoiced: { value: "287.85", currency: "EUR" },
    deposit: {
      toAddress: DEPOSIT_ADDRESS,
      amount: "313.76",
      currency: "usdc",
      chain: "ethereum",
    },
  },
})

/** `PayoutClaim` in proof order; only the fields a wallet reads carry values. */
function payout(over: Partial<Record<number, bigint>> = {}): string[] {
  const fields = Array.from({ length: 13 }, () => 0n)
  fields[PAYOUT_INPUT.bridgeKeyHash] = BRIDGE_KEY
  fields[PAYOUT_INPUT.ibanHash] = IBAN_HASH
  fields[PAYOUT_INPUT.depositAddressLen] = 42n
  fields[PAYOUT_INPUT.depositAddressWords] = ADDRESS_WORDS[0]!
  fields[PAYOUT_INPUT.depositAddressWords + 1] = ADDRESS_WORDS[1]!
  fields[PAYOUT_INPUT.commitment] = COMMITMENT
  fields[PAYOUT_INPUT.destinationMinor] = 28785n
  fields[PAYOUT_INPUT.destinationCurrency] = packCurrency("EUR")
  fields[PAYOUT_INPUT.sourceAmount] = SOURCE
  for (const [at, value] of Object.entries(over)) fields[Number(at)] = value!
  return fields.map((f) => `0x${f.toString(16)}`)
}

const deductions = { tip: WITHDRAW_PROCESSOR_TIP, cut: 0n }

const check = (over: Partial<Record<number, bigint>> = {}, edit?: (l: InvoiceHandoffLink) => void) => {
  const built = link()
  edit?.(built)
  return checkInvoiceHandoff({ link: built, publicInputs: payout(over), deductions })
}

describe("the circuits' names, as this package mirrors them", () => {
  it("hash a payee domain the way invoice_dkim::payee_field does", async () => {
    expect(await payeeDomainHash("nordwind.example")).toBe(PAYEE)
    // The domain is lowercased before it is packed, as the circuit's bytes already are.
    expect(await payeeDomainHash("Nordwind.Example")).toBe(PAYEE)
  })

  it("hash an account the way payoutAttest does", async () => {
    expect(await ibanHash(IBAN)).toBe(IBAN_HASH)
    expect(await payoutDestinationHash({ iban: IBAN })).toBe(IBAN_HASH)
  })

  it("keep a UK pair under its own tag, so it is never read as an IBAN", async () => {
    const pair = { accountNumber: "12345678", sortCode: "12-34-56" }
    expect(await ukAccountHash(pair)).not.toBe(await ibanHash("12345678"))
    expect(await payoutDestinationHash({ ukAccount: pair })).toBe(await ukAccountHash(pair))
  })

  it("bind the intent as well as the account in the payout commitment", async () => {
    expect(await payoutCommitment("intent-nordwind", IBAN_HASH)).toBe(COMMITMENT)
    expect(await payoutCommitment("intent-other", IBAN_HASH)).not.toBe(COMMITMENT)
  })

  it("read the deposit address back out of the fields the proof publishes", () => {
    expect(depositAddressFromFields(42n, ADDRESS_WORDS)).toBe(DEPOSIT_ADDRESS)
    expect(() => depositAddressFromFields(41n, ADDRESS_WORDS)).toThrow(/Ethereum address/)
  })

  it("pack a currency big-endian, as the leaves publish a figure's", () => {
    expect(packCurrency("eur")).toBe(0x455552n)
    expect(packCurrency("USD")).toBe(0x555344n)
  })
})

describe("the link", () => {
  it("round-trips through the fragment and the URL", () => {
    expect(decodeInvoiceHandoff(encodeInvoiceHandoff(link()))).toEqual(link())
    const url = invoiceHandoffUrl("http://localhost:5173", link())
    expect(url.startsWith("http://localhost:5173/invoice-pay#")).toBe(true)
    expect(parseInvoiceHandoffUrl(url)).toEqual(link())
  })

  it("carries no payer: the wallet is the only thing that names one", () => {
    expect(JSON.parse(JSON.stringify(link().terms))).not.toHaveProperty("payer")
    expect(encodeInvoiceHandoff(link())).not.toContain("payer")
  })

  it("refuses a version it does not know, and anything that is not a fragment", () => {
    const future = encodeInvoiceHandoff({ ...link(), v: 2 })
    expect(() => decodeInvoiceHandoff(future)).toThrow(InvoiceHandoffLinkError)
    expect(() => decodeInvoiceHandoff("not a fragment!")).toThrow(InvoiceHandoffLinkError)
    expect(() => decodeInvoiceHandoff("")).toThrow(InvoiceHandoffLinkError)
  })

  it("refuses a link missing what it has to carry, rather than half-reading it", () => {
    const partial = { ...link() } as Record<string, unknown>
    delete partial.show
    const fragment = Buffer.from(JSON.stringify(partial)).toString("base64url")
    expect(() => decodeInvoiceHandoff(fragment)).toThrow(InvoiceHandoffLinkError)
  })
})

describe("what a wallet checks before it funds anything", () => {
  it("passes the proof Bridge signed for this payment, and names the address it funds", async () => {
    await expect(check()).resolves.toBe(DEPOSIT_ADDRESS)
  })

  it("puts this wallet in the terms, and nothing from the link", () => {
    const payer = { toBigInt: () => 0x07n } as never
    const terms = invoiceTermsFor(link(), payer)
    expect(terms.payer).toBe(0x07n)
    expect(terms.funded).toBe(FUNDED)
    expect(terms.ibanHash).toBe(IBAN_HASH)
    expect(terms.intentLen).toBe(15n)
  })

  it("refuses a proof signed by another key", async () => {
    await expect(check({ [PAYOUT_INPUT.bridgeKeyHash]: 0x9n })).rejects.toThrow(/another key/)
  })

  it("refuses a proof of a payment to another account", async () => {
    await expect(check({ [PAYOUT_INPUT.ibanHash]: 0x1234n })).rejects.toThrow(/another account/)
  })

  it("refuses a link that shows an account the terms do not pay", async () => {
    await expect(
      check({}, (l) => {
        l.show.destination = { iban: "GB33BUKB20201555555555" }
      }),
    ).rejects.toThrow(/shows an account/)
  })

  it("refuses a link that shows a supplier the terms do not pay", async () => {
    await expect(
      check({}, (l) => {
        l.show.payeeDomain = "attacker.example"
      }),
    ).rejects.toThrow(/shows a supplier/)
  })

  it("refuses a proof whose reference is another intent's", async () => {
    await expect(check({ [PAYOUT_INPUT.commitment]: 0x1n })).rejects.toThrow(/not this intent's/)
  })

  it("refuses a proof of another figure or another currency", async () => {
    await expect(check({ [PAYOUT_INPUT.destinationMinor]: 28786n })).rejects.toThrow(/another figure/)
    await expect(check({ [PAYOUT_INPUT.destinationCurrency]: packCurrency("USD") })).rejects.toThrow(
      /another currency/,
    )
  })

  /** The figure `fund` pulls out of the payer: recomputed, never believed. */
  it("refuses a link whose funded amount is not Bridge's source plus what L1 takes", async () => {
    await expect(
      check({}, (l) => {
        l.terms.funded = (FUNDED + 1n).toString()
      }),
    ).rejects.toThrow(/would not hold what Bridge asks/)
    await expect(
      checkInvoiceHandoff({ link: link(), publicInputs: payout(), deductions: { tip: 0n, cut: 0n } }),
    ).rejects.toThrow(/would not hold what Bridge asks/)
  })

  it("refuses a proof that funds an address other than the one shown", async () => {
    await expect(
      check({}, (l) => {
        l.show.deposit.toAddress = "0x0000000000000000000000000000000000000001"
      }),
    ).rejects.toThrow(/funds another address/)
  })

  it("refuses anything that is not this circuit's proof", async () => {
    await expect(
      checkInvoiceHandoff({ link: link(), publicInputs: payout().slice(0, 10), deductions }),
    ).rejects.toThrow(InvoiceHandoffRefused)
  })
})
