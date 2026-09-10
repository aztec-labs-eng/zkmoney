/**
 * The bank-payout path. Every case here is about one question: can anything other than the payee's
 * own signed reply decide where the money goes?
 */
import { createSign, generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import {
  completePayout,
  payoutInBody,
  parseIban,
  payoutCommitment,
  preparePayout,
  PayoutRefused,
  verifyWebhook,
  webhookDigest,
  webhookPreimage,
  WEBHOOK_MAX_AGE_SECONDS,
  type BridgeApi,
  type ExternalAccount,
  type ExternalAccountRequest,
  type MatchLevel,
  type PayoutConfig,
  type PayoutDetails,
  type Transfer,
  type TransferRequest,
} from "../src/pay/index.js"

const IBAN = "IE04MODR99035512826162"
const ACCOUNT_ID = "ext_acct_1"
const TRANSFER_ID = "tr_1"

const BODY = [
  "Please pay:",
  "IBAN: IE04 MODR 9903 5512 8261 62",
  "Account name: Figma Ireland Ltd",
  "Address: 2 Grand Canal Square",
  "City: Dublin",
  "Postal code: D02 A342",
  "Country: IRL",
].join("\n")

const CONFIG: PayoutConfig = {
  customerId: "cust_us",
  source: { chain: "ethereum", currency: "usdc" },
}

/** What the invoice printed, completed the way the pay path completes it. */
function details(body = BODY): PayoutDetails {
  const hints = payoutInBody(body)
  if (!hints) throw new Error("fixture body carries no IBAN")
  return completePayout(hints)!
}

function transfer(over: Partial<Transfer> = {}): Transfer {
  return {
    id: TRANSFER_ID,
    state: "awaiting_funds",
    source_deposit_instructions: {
      payment_rail: "ethereum",
      amount: "287.85",
      currency: "usdc",
      to_address: "0xbridge",
    },
    destination: { payment_rail: "sepa", currency: "eur", external_account_id: ACCOUNT_ID },
    ...over,
  }
}

/** Records what it was asked, so the assertions can be about the request and not only the answer. */
function fakeBridge(
  over: {
    matchLevel?: MatchLevel
    validatedName?: string
    confirmed?: Transfer
  } = {},
) {
  const calls = {
    accounts: [] as { body: ExternalAccountRequest; key: string }[],
    transfers: [] as { body: TransferRequest; key: string }[],
    reads: [] as string[],
  }
  const api: BridgeApi = {
    async createExternalAccount(body, key): Promise<ExternalAccount> {
      calls.accounts.push({ body, key })
      return {
        id: ACCOUNT_ID,
        account_verification: {
          match_level: over.matchLevel ?? "match",
          ...(over.validatedName ? { validated_account_owner_name: over.validatedName } : {}),
        },
      }
    },
    async createTransfer(body, key) {
      calls.transfers.push({ body, key })
      return { id: TRANSFER_ID, state: "awaiting_funds" }
    },
    async transfer(id) {
      calls.reads.push(id)
      return over.confirmed ?? transfer()
    },
  }
  return { api, calls }
}

const request = (over: Partial<Parameters<typeof preparePayout>[0]> = {}) => ({
  intentId: "intent-figma",
  details: details(),
  amount: "287.85",
  currency: "EUR",
  reference: "INV-42",
  config: CONFIG,
  bridge: fakeBridge().api,
  ...over,
})

describe("reading payout details out of a body", () => {
  it("takes a labelled IBAN, name and address", () => {
    expect(payoutInBody(BODY)).toMatchObject({
      iban: { value: IBAN, countryAlpha3: "IRL" },
      accountName: "Figma Ireland Ltd",
      address: { streetLine1: "2 Grand Canal Square", city: "Dublin", country: "IRL" },
    })
  })

  it("rejects an IBAN that fails its own check digits", () => {
    expect(parseIban("IE05MODR99035512826162")).toBeNull()
    expect(parseIban("not an iban")).toBeNull()
  })

  it("takes nothing from a body that answers a label twice", () => {
    expect(payoutInBody(`${BODY}\nIBAN: GB29 NWBK 6016 1331 9268 19`)).toBeNull()
  })

  // Only the IBAN has to be printed. The rest is what an AP department already keeps on file.
  it("still reads an invoice that prints only the account number", () => {
    const hints = payoutInBody("Please pay IBAN: IE04 MODR 9903 5512 8261 62")
    expect(hints?.iban?.value).toBe(IBAN)
    expect(hints?.accountName).toBeUndefined()
    expect(completePayout(hints!)).toBeNull()
  })

  it("takes nothing from a body with no labelled account number", () => {
    expect(
      payoutInBody(
        BODY.split("\n")
          .filter((l) => !l.startsWith("IBAN"))
          .join("\n"),
      ),
    ).toBeNull()
  })

  it("completes from the payer's supplier record without ever taking an IBAN from it", () => {
    const hints = payoutInBody("IBAN: IE04 MODR 9903 5512 8261 62")!
    const complete = completePayout(hints, {
      accountName: "Figma Ireland Ltd",
      address: { streetLine1: "2 Grand Canal Square", city: "Dublin", postalCode: "D02 A342" },
    })
    expect(complete).toMatchObject({
      iban: { value: IBAN },
      accountName: "Figma Ireland Ltd",
      // Falls back to the IBAN's own country rather than being guessed.
      address: { country: "IRL" },
    })
  })

  // An account number in a quoted footer is not an instruction; only a labelled line is.
  it("ignores a bare number with no label", () => {
    expect(payoutInBody(`Regards\n${IBAN}\nAccount name: Figma`)).toBeNull()
  })

  it("accepts a country written as alpha-2", () => {
    expect(payoutInBody(BODY.replace("Country: IRL", "Country: IE"))?.address?.country).toBe("IRL")
  })
})

describe("preparing a payout", () => {
  it("files the signed details under our own customer and pays the confirmed address", async () => {
    const bridge = fakeBridge()
    const instruction = await preparePayout(request({ bridge: bridge.api }))

    expect(instruction).toMatchObject({
      transferId: TRANSFER_ID,
      chain: "ethereum",
      currency: "usdc",
      amount: "287.85",
      toAddress: "0xbridge",
      payout: { externalAccountId: ACCOUNT_ID, account: IBAN, matchLevel: "match" },
    })
    expect(bridge.calls.accounts[0]?.body).toMatchObject({
      account_type: "iban",
      currency: "eur",
      account_owner_type: "business",
      business_name: "Figma Ireland Ltd",
      iban: { account_number: IBAN, country: "IRL" },
      address: { street_line_1: "2 Grand Canal Square", postal_code: "D02 A342", country: "IRL" },
    })
    expect(bridge.calls.transfers[0]!.body).toMatchObject({
      on_behalf_of: "cust_us",
      amount: "287.85",
      client_reference_id: payoutCommitment("intent-figma", { iban: IBAN }),
      destination: { payment_rail: "sepa", currency: "eur", external_account_id: ACCOUNT_ID },
    })
  })

  // The address a create call reported is one hop. The one the escrow pays is read back.
  it("re-reads the transfer rather than trusting the create response", async () => {
    const bridge = fakeBridge()
    await preparePayout(request({ bridge: bridge.api }))
    expect(bridge.calls.reads).toEqual([TRANSFER_ID])
  })

  it("keys both writes off the payout's own inputs, so a retry cannot pay twice", async () => {
    const first = fakeBridge()
    const second = fakeBridge()
    await preparePayout(request({ bridge: first.api }))
    await preparePayout(request({ bridge: second.api }))

    expect(first.calls.accounts[0]?.key).toBe(second.calls.accounts[0]?.key)
    expect(first.calls.transfers[0]?.key).toBe(second.calls.transfers[0]?.key)
    expect(first.calls.accounts[0]?.key).not.toBe(first.calls.transfers[0]?.key)
  })

  // A British invoice prints an account number and a sort code and never an IBAN.
  it("files a UK pair on Faster Payments, in the shape Bridge takes", async () => {
    const bridge = fakeBridge()
    const ukAccount = { accountNumber: "12345678", sortCode: "20-00-00" }
    const instruction = await preparePayout(
      request({
        bridge: bridge.api,
        currency: "GBP",
        details: { ...details(), iban: undefined, ukAccount },
      }),
    )

    expect(instruction.payout.account).toBe("12345678/20-00-00")
    expect(bridge.calls.accounts[0]?.body).toMatchObject({
      account_type: "gb",
      currency: "gbp",
      // Bridge takes six digits; the invoice prints it hyphenated and the hash keeps that form.
      account: { account_number: "12345678", sort_code: "200000" },
    })
    expect(bridge.calls.transfers[0]!.body).toMatchObject({
      client_reference_id: payoutCommitment("intent-figma", { ukAccount }),
      destination: { payment_rail: "faster_payments", currency: "gbp" },
    })
  })

  /** Bridge's transfer has no remittance field for this rail, so a reference is dropped, not faked. */
  it("carries no remittance line on a rail that has none", async () => {
    const bridge = fakeBridge()
    await preparePayout(
      request({
        bridge: bridge.api,
        currency: "GBP",
        reference: "INV-20021",
        details: {
          ...details(),
          iban: undefined,
          ukAccount: { accountNumber: "12345678", sortCode: "20-00-00" },
        },
      }),
    )
    expect(bridge.calls.transfers[0]!.body).toMatchObject({
      destination: { payment_rail: "faster_payments" },
    })
    expect(bridge.calls.transfers[0]!.body.destination).not.toHaveProperty("sepa_reference")
  })

  it("refuses a currency SEPA would have to convert", async () => {
    await expect(preparePayout(request({ currency: "USD" }))).rejects.toThrow(
      /not payable on its rail/,
    )
  })

  it.each(["close_match", "no_match", "pending", "error"] as const)(
    "refuses a holder verification of %s",
    async (matchLevel) => {
      const bridge = fakeBridge({ matchLevel, validatedName: "Someone Else Ltd" })
      await expect(preparePayout(request({ bridge: bridge.api }))).rejects.toThrow(PayoutRefused)
    },
  )

  it("lets close_match through only when an operator asked for it", async () => {
    const bridge = fakeBridge({ matchLevel: "close_match" })
    const instruction = await preparePayout(
      request({ bridge: bridge.api, config: { ...CONFIG, acceptCloseMatch: true } }),
    )
    expect(instruction.payout.matchLevel).toBe("close_match")
  })

  it.each([
    ["a transfer that is not awaiting funds", transfer({ state: "canceled" })],
    [
      "a transfer pointing at another account",
      transfer({ destination: { external_account_id: "ext_other" } }),
    ],
    [
      "a transfer for another amount",
      transfer({
        source_deposit_instructions: { amount: "1.00", currency: "usdc", to_address: "0xbridge" },
      }),
    ],
    [
      "a transfer with no deposit address",
      transfer({ source_deposit_instructions: { amount: "287.85", currency: "usdc" } }),
    ],
  ])("refuses %s", async (_why, confirmed) => {
    const bridge = fakeBridge({ confirmed })
    await expect(preparePayout(request({ bridge: bridge.api }))).rejects.toThrow(PayoutRefused)
  })
})

describe("webhook signatures", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString()
  const body = JSON.stringify({ event_type: "transfer.updated", event_id: "ev_1" })
  const now = 1_800_000_000

  const sign = (stamp: number, payload: string) =>
    `t=${stamp},v0=${createSign("RSA-SHA256")
      .update(webhookDigest(webhookPreimage(String(stamp), payload)))
      .sign(privateKey, "base64")}`

  it("accepts a fresh signature over the exact bytes", () => {
    expect(
      verifyWebhook({ rawBody: body, header: sign(now, body), publicKey: pem, nowSeconds: now }),
    ).toBe(true)
  })

  // Re-serialising a parsed body changes the bytes, so the raw body is the only valid input.
  it("rejects a body that was re-encoded on the way in", () => {
    const reencoded = JSON.stringify(JSON.parse(body), null, 2)
    expect(
      verifyWebhook({
        rawBody: reencoded,
        header: sign(now, body),
        publicKey: pem,
        nowSeconds: now,
      }),
    ).toBe(false)
  })

  it("rejects a replay outside the freshness window", () => {
    const stale = now - WEBHOOK_MAX_AGE_SECONDS - 1
    expect(
      verifyWebhook({ rawBody: body, header: sign(stale, body), publicKey: pem, nowSeconds: now }),
    ).toBe(false)
  })

  it("rejects a signature from another key, a malformed header and no header", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const foreign = `t=${now},v0=${createSign("RSA-SHA256")
      .update(webhookDigest(webhookPreimage(String(now), body)))
      .sign(other.privateKey, "base64")}`

    expect(verifyWebhook({ rawBody: body, header: foreign, publicKey: pem, nowSeconds: now })).toBe(
      false,
    )
    expect(
      verifyWebhook({ rawBody: body, header: "garbage", publicKey: pem, nowSeconds: now }),
    ).toBe(false)
    expect(
      verifyWebhook({ rawBody: body, header: undefined, publicKey: pem, nowSeconds: now }),
    ).toBe(false)
  })
})
