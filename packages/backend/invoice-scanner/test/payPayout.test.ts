/**
 * The bank-payout path. Every case here is about one question: can anything other than the payee's
 * own signed reply decide where the money goes?
 */
import { createSign, generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import {
  BridgeError,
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

const IBAN = "DE89370400440532013000"
const ACCOUNT_ID = "ext_acct_1"
const TRANSFER_ID = "tr_1"

const BODY = [
  "Please pay:",
  "IBAN: DE89 3704 0044 0532 0130 00",
  "Account name: Nordwind GmbH",
  "Address: Hafenstrasse 12",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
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
    source: { amount: "341.12", currency: "usdc", payment_rail: "ethereum" },
    source_deposit_instructions: {
      payment_rail: "ethereum",
      amount: "341.12",
      currency: "usdc",
      to_address: "0xbridge",
    },
    destination: {
      payment_rail: "sepa",
      currency: "eur",
      external_account_id: ACCOUNT_ID,
      amount: "312.40",
    },
    receipt: { exchange_rate: "1.0920" },
    ...over,
  }
}

/** Records what it was asked, so the assertions can be about the request and not only the answer. */
function fakeBridge(
  over: {
    matchLevel?: MatchLevel
    /** What a later read of the account says, once the holder check has run. */
    laterLevel?: MatchLevel
    validatedName?: string
    confirmed?: Transfer
    held?: ExternalAccount[]
    /** Account ids the dashboard has deleted: Bridge answers 404 for them. */
    gone?: string[]
    /** The account is deactivated: reads say so, and a transfer to it is refused until revived. */
    deactivated?: boolean
  } = {},
) {
  const calls = {
    accounts: [] as { body: ExternalAccountRequest; key: string }[],
    transfers: [] as { body: TransferRequest; key: string }[],
    reads: [] as string[],
    accountReads: [] as string[],
    revived: [] as string[],
  }
  const account = (level: MatchLevel): ExternalAccount =>
    level === "unverified"
      ? { id: ACCOUNT_ID }
      : {
          id: ACCOUNT_ID,
          account_verification: {
            match_level: level,
            ...(over.validatedName ? { validated_account_owner_name: over.validatedName } : {}),
          },
        }
  const api: BridgeApi = {
    async createExternalAccount(body, key): Promise<ExternalAccount> {
      calls.accounts.push({ body, key })
      return account(over.matchLevel ?? "match")
    },
    async externalAccount(id) {
      calls.accountReads.push(id)
      if (over.gone?.includes(id)) {
        throw new BridgeError(
          404,
          `/external_accounts/${id}`,
          JSON.stringify({ code: "not_found" }),
        )
      }
      return {
        ...account(over.laterLevel ?? over.matchLevel ?? "match"),
        id,
        ...(over.deactivated ? { active: false } : {}),
      }
    },
    async externalAccounts() {
      return over.held ?? []
    },
    async reactivateExternalAccount(id) {
      calls.revived.push(id)
      over.deactivated = false
      return { ...account(over.laterLevel ?? over.matchLevel ?? "match"), id, active: true }
    },
    async createTransfer(body, key) {
      if (over.deactivated) {
        throw new BridgeError(
          400,
          "/transfers",
          JSON.stringify({ code: "deactivated_external_account" }),
        )
      }
      calls.transfers.push({ body, key })
      return { id: TRANSFER_ID, state: "awaiting_funds" }
    },
    async transfer(id) {
      calls.reads.push(id)
      if (over.confirmed) return over.confirmed
      // Read back as asked: the destination the create named, its amount fixed.
      const asked = calls.transfers[calls.transfers.length - 1]?.body.destination
      return transfer(
        asked
          ? {
              destination: {
                payment_rail: asked.payment_rail,
                currency: asked.currency,
                external_account_id: asked.external_account_id,
                amount: asked.amount,
              },
            }
          : {},
      )
    },
  }
  return { api, calls }
}

const request = (over: Partial<Parameters<typeof preparePayout>[0]> = {}) => ({
  intentId: "intent-nordwind",
  details: details(),
  amount: "312.40",
  currency: "EUR",
  reference: "INV-42",
  config: CONFIG,
  bridge: fakeBridge().api,
  ...over,
})

describe("reading payout details out of a body", () => {
  it("takes a labelled IBAN, name and address", () => {
    expect(payoutInBody(BODY)).toMatchObject({
      iban: { value: IBAN, countryAlpha3: "DEU" },
      accountName: "Nordwind GmbH",
      address: { streetLine1: "Hafenstrasse 12", city: "Hamburg", country: "DEU" },
    })
  })

  it("rejects an IBAN that fails its own check digits", () => {
    expect(parseIban("DE88370400440532013000")).toBeNull()
    expect(parseIban("not an iban")).toBeNull()
  })

  it("takes nothing from a body that answers a label twice", () => {
    expect(payoutInBody(`${BODY}\nIBAN: GB29 NWBK 6016 1331 9268 19`)).toBeNull()
  })

  // Only the IBAN has to be printed. The rest is what an AP department already keeps on file.
  it("still reads an invoice that prints only the account number", () => {
    const hints = payoutInBody("Please pay IBAN: DE89 3704 0044 0532 0130 00")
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
    const hints = payoutInBody("IBAN: DE89 3704 0044 0532 0130 00")!
    const complete = completePayout(hints, {
      accountName: "Nordwind GmbH",
      address: { streetLine1: "Hafenstrasse 12", city: "Hamburg", postalCode: "20457" },
    })
    expect(complete).toMatchObject({
      iban: { value: IBAN },
      accountName: "Nordwind GmbH",
      // Falls back to the IBAN's own country rather than being guessed.
      address: { country: "DEU" },
    })
  })

  // An account number in a quoted footer is not an instruction; only a labelled line is.
  it("ignores a bare number with no label", () => {
    expect(payoutInBody(`Regards\n${IBAN}\nAccount name: Nordwind`)).toBeNull()
  })

  it("accepts a country written as alpha-2", () => {
    expect(payoutInBody(BODY.replace("Country: DEU", "Country: DE"))?.address?.country).toBe("DEU")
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
      amount: "341.12",
      invoiced: { amount: "312.40", currency: "EUR" },
      toAddress: "0xbridge",
      payout: { externalAccountId: ACCOUNT_ID, account: IBAN, matchLevel: "match" },
    })
    expect(bridge.calls.accounts[0]?.body).toMatchObject({
      account_type: "iban",
      currency: "eur",
      account_owner_type: "business",
      business_name: "Nordwind GmbH",
      iban: { account_number: IBAN, country: "DEU" },
      address: { street_line_1: "Hafenstrasse 12", postal_code: "20457", country: "DEU" },
    })
    expect(bridge.calls.transfers[0]!.body).toMatchObject({
      on_behalf_of: "cust_us",
      client_reference_id: payoutCommitment("intent-nordwind", { iban: IBAN }),
      destination: {
        payment_rail: "sepa",
        currency: "eur",
        external_account_id: ACCOUNT_ID,
        amount: "312.40",
      },
    })
  })

  // The address a create call reported is one hop. The one the escrow pays is read back.
  it("re-reads the transfer rather than trusting the create response", async () => {
    const bridge = fakeBridge()
    await preparePayout(request({ bridge: bridge.api }))
    expect(bridge.calls.reads).toEqual([TRANSFER_ID])
  })

  // Every create is keyed fresh. Bridge refuses a key older than 24h with a 422 carrying no code,
  // which nothing downstream reads, so a payout whose supplier was filed yesterday dies there.
  // Repeating costs nothing: Bridge dedupes an account by its own data and `heldAccount` adopts
  // the one it holds, and a second transfer is only a deposit address nobody funds. Paying one
  // invoice twice is what `InvoiceNullifiers` refuses, not either key.
  it("keys every create freshly, so a key is never reused past the provider's window", async () => {
    const first = fakeBridge()
    const second = fakeBridge()
    await preparePayout(request({ bridge: first.api }))
    await preparePayout(request({ bridge: second.api }))

    expect(first.calls.accounts[0]?.key).not.toBe(second.calls.accounts[0]?.key)
    expect(first.calls.transfers[0]?.key).not.toBe(second.calls.transfers[0]?.key)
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
      client_reference_id: payoutCommitment("intent-nordwind", { ukAccount }),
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
        reference: "INV-2026-0527",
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
        destination: {
          payment_rail: "sepa",
          currency: "eur",
          external_account_id: ACCOUNT_ID,
          amount: "1.00",
        },
      }),
    ],
    [
      "a transfer with no deposit address",
      transfer({ source_deposit_instructions: { amount: "312.40", currency: "usdc" } }),
    ],
  ])("refuses %s", async (_why, confirmed) => {
    const bridge = fakeBridge({ confirmed })
    await expect(preparePayout(request({ bridge: bridge.api }))).rejects.toThrow(PayoutRefused)
  })
})

describe("Bridge refusing the account's standing", () => {
  const endorsement = JSON.stringify({
    code: "endorsement_requirements_not_met",
    message:
      "Please review and complete the listed requirements to gain access to the SEPA/Euro services.",
    requirements: { kyc_with_proof_of_address: "https://bridge.example/kyc/abc" },
  })
  const notEnabled = JSON.stringify({
    code: "invalid_parameters",
    message: "Please resubmit the following parameters that are either missing or invalid",
    source: {
      location: "body",
      key: { account_type: "not enabled for your account. Please contact Bridge" },
    },
  })
  const path = "/customers/cust_us/external_accounts"

  it("fixes the payee's figure and takes Bridge's source amount and rate", async () => {
    const bridge = fakeBridge()
    const deposit = await preparePayout(request({ bridge: bridge.api }))
    const sent = bridge.calls.transfers[0]!.body
    expect(sent).not.toHaveProperty("amount")
    expect(sent.destination.amount).toBe("312.40")
    expect(sent.source).toEqual({ payment_rail: "ethereum", currency: "usdc" })
    expect(deposit.amount).toBe("341.12")
    expect(deposit.currency).toBe("usdc")
    expect(deposit.invoiced).toEqual({ amount: "312.40", currency: "EUR" })
    expect(deposit.exchangeRate).toBe("1.0920")
  })

  it("refuses a transfer whose destination reads 312.4 as another figure only when it is", async () => {
    const same = fakeBridge({
      confirmed: transfer({
        destination: {
          payment_rail: "sepa",
          currency: "eur",
          external_account_id: ACCOUNT_ID,
          amount: "312.4",
        },
      }),
    })
    await expect(preparePayout(request({ bridge: same.api }))).resolves.toBeTruthy()
    const other = fakeBridge({
      confirmed: transfer({
        destination: {
          payment_rail: "sepa",
          currency: "eur",
          external_account_id: ACCOUNT_ID,
          amount: "300.00",
        },
      }),
    })
    await expect(preparePayout(request({ bridge: other.api }))).rejects.toThrow(/another amount/)
  })

  it("files the bank's name and the BIC the invoice printed", async () => {
    const bridge = fakeBridge()
    await preparePayout(
      request({
        bridge: bridge.api,
        details: { ...details(), bankName: "Nordbank", bic: "NORDDEHH" },
      }),
    )
    expect(bridge.calls.accounts[0]!.body.bank_name).toBe("Nordbank")
    expect(bridge.calls.accounts[0]!.body.iban?.bic).toBe("NORDDEHH")
  })

  it("files a sole trader by first and last name", async () => {
    const bridge = fakeBridge()
    await preparePayout(
      request({
        bridge: bridge.api,
        details: { ...details(), accountName: "Jane Example", accountOwnerType: "individual" },
      }),
    )
    expect(bridge.calls.accounts[0]!.body).toMatchObject({
      account_owner_type: "individual",
      account_owner_name: "Jane Example",
      first_name: "Jane",
      last_name: "Example",
    })
    expect(bridge.calls.accounts[0]!.body.business_name).toBeUndefined()
    await expect(
      preparePayout(
        request({ details: { ...details(), accountName: "Cher", accountOwnerType: "individual" } }),
      ),
    ).rejects.toThrow(/person with one name/)
  })

  it("files again under a fresh key when the replayed account was deleted", async () => {
    const inner = fakeBridge({ gone: ["ext_acct_deleted"] })
    let creates = 0
    const api: BridgeApi = {
      ...inner.api,
      async createExternalAccount(body, key) {
        creates++
        const created = await inner.api.createExternalAccount(body, key)
        return creates === 1 ? { ...created, id: "ext_acct_deleted" } : created
      },
    }
    const deposit = await preparePayout(
      request({
        bridge: api,
        config: { ...CONFIG, holderVerificationWaitMs: 0 },
      }),
    )
    expect(creates).toBe(2)
    expect(inner.calls.accounts[0]!.key).not.toBe(inner.calls.accounts[1]!.key)
    expect(deposit.payout.externalAccountId).toBe(ACCOUNT_ID)
  })

  it("revives an account the dashboard deactivated, from the read or from the transfer", async () => {
    const fromRead = fakeBridge({ deactivated: true })
    const one = await preparePayout(request({ bridge: fromRead.api }))
    expect(fromRead.calls.revived).toEqual([ACCOUNT_ID])
    expect(one.transferId).toBe(TRANSFER_ID)

    // The read says active; only the transfer knows.
    const inner = fakeBridge()
    let refused = false
    const api: BridgeApi = {
      ...inner.api,
      async createTransfer(body, key) {
        if (!refused) {
          refused = true
          throw new BridgeError(
            400,
            "/transfers",
            JSON.stringify({ code: "deactivated_external_account" }),
          )
        }
        return inner.api.createTransfer(body, key)
      },
    }
    const two = await preparePayout(request({ bridge: api }))
    expect(inner.calls.revived).toEqual([ACCOUNT_ID])
    expect(two.transferId).toBe(TRANSFER_ID)
  })

  it("carries a fresh filing forward when the provider cannot read it back either", async () => {
    const inner = fakeBridge({ gone: ["ext_acct_ghost"] })
    const api: BridgeApi = {
      ...inner.api,
      async createExternalAccount(body, key) {
        const created = await inner.api.createExternalAccount(body, key)
        return { ...created, id: "ext_acct_ghost" }
      },
    }
    const deposit = await preparePayout(request({ bridge: api }))
    expect(inner.calls.accounts).toHaveLength(2)
    expect(deposit.payout.externalAccountId).toBe("ext_acct_ghost")
  })

  // A second press files again under its own key. Bridge dedupes on the account's own details, so
  // it answers `duplicate_external_account` and the payout adopts the account Bridge already holds.
  it("lands a second press on the account Bridge holds, under a key of its own", async () => {
    const one = fakeBridge()
    await preparePayout(request({ bridge: one.api, intentId: "intent-one" }))

    const held: ExternalAccount = {
      id: "ext_acct_held",
      currency: "eur",
      iban: { last_4: details().iban!.value.slice(-4) },
      account_verification: { match_level: "match" },
    }
    const two = fakeBridge({
      held: [held],
      confirmed: transfer({
        destination: { payment_rail: "sepa", currency: "eur", external_account_id: held.id },
      }),
    })
    const api: BridgeApi = {
      ...two.api,
      async createExternalAccount(body, key) {
        two.calls.accounts.push({ body, key })
        throw new BridgeError(400, path, JSON.stringify({ code: "duplicate_external_account" }))
      },
    }
    const deposit = await preparePayout(request({ bridge: api, intentId: "intent-two" }))

    expect(two.calls.accounts[0]!.key).not.toBe(one.calls.accounts[0]!.key)
    expect(deposit.payout.externalAccountId).toBe("ext_acct_held")
  })

  it("waits for a pending holder check, and names what it filed when it stays pending", async () => {
    const settles = fakeBridge({ matchLevel: "pending", laterLevel: "match" })
    const deposit = await preparePayout(
      request({ bridge: settles.api, config: { ...CONFIG, holderVerificationWaitMs: 50 } }),
    )
    expect(deposit.payout.matchLevel).toBe("match")
    expect(settles.calls.accountReads).toEqual([ACCOUNT_ID])

    const stuck = fakeBridge({ matchLevel: "pending" })
    await expect(preparePayout(request({ bridge: stuck.api }))).rejects.toThrow(
      /could not be verified: pending, filed as "/,
    )
  })

  it("pays an account the provider offers no holder check on, and says so", async () => {
    const none = fakeBridge({ matchLevel: "unverified" })
    const deposit = await preparePayout(request({ bridge: none.api }))
    expect(deposit.payout.matchLevel).toBe("unverified")
    expect(none.calls.transfers).toHaveLength(1)
  })

  it("pays on a pending holder check only when told to", async () => {
    const stuck = fakeBridge({ matchLevel: "pending" })
    const deposit = await preparePayout(
      request({ bridge: stuck.api, config: { ...CONFIG, acceptPending: true } }),
    )
    expect(deposit.payout.matchLevel).toBe("pending")
  })

  it("reuses the account Bridge already holds when it refuses to file it twice", async () => {
    const last4 = details().iban!.value.slice(-4)
    const held: ExternalAccount = {
      id: "ext_acct_held",
      currency: "eur",
      iban: { last_4: last4 },
      account_verification: { match_level: "match" },
    }
    const inner = fakeBridge({
      held: [held],
      confirmed: transfer({
        destination: { payment_rail: "sepa", currency: "eur", external_account_id: held.id },
      }),
    })
    const api: BridgeApi = {
      ...inner.api,
      async createExternalAccount() {
        throw new BridgeError(400, path, JSON.stringify({ code: "duplicate_external_account" }))
      },
    }
    const deposit = await preparePayout(request({ bridge: api }))
    expect(deposit.payout.externalAccountId).toBe("ext_acct_held")
    expect(inner.calls.transfers[0]!.body.destination.external_account_id).toBe("ext_acct_held")
  })

  it("takes the live account when a deactivated one shares its last four digits", async () => {
    const last_4 = details().iban!.value.slice(-4)
    const dead: ExternalAccount = {
      id: "ext_acct_dead",
      currency: "eur",
      iban: { last_4 },
      active: false,
    }
    const live: ExternalAccount = {
      id: "ext_acct_live",
      currency: "eur",
      iban: { last_4 },
      active: true,
    }
    const inner = fakeBridge({
      held: [dead, live],
      confirmed: transfer({
        destination: { payment_rail: "sepa", currency: "eur", external_account_id: live.id },
      }),
    })
    const deposit = await preparePayout(request({ bridge: refusingDuplicate(inner.api) }))
    expect(deposit.payout.externalAccountId).toBe("ext_acct_live")
  })

  it("says how far it searched when the account Bridge holds is not in the list", async () => {
    const inner = fakeBridge({
      held: [{ id: "ext_acct_other", currency: "eur", iban: { last_4: "9999" } }],
    })
    await expect(
      preparePayout(request({ bridge: refusingDuplicate(inner.api) })),
    ).rejects.toMatchObject({
      refusal: "payout provider already holds this account and will not file it twice",
      detail: "eur on sepa; searched 1, matched 0",
    })
  })

  it("takes the account whose owner name the invoice names, when four digits are not enough", async () => {
    const last_4 = details().iban!.value.slice(-4)
    const theirs: ExternalAccount = {
      id: "ext_acct_theirs",
      currency: "eur",
      iban: { last_4 },
      account_owner_name: "Sudwind AG",
    }
    const ours: ExternalAccount = {
      id: "ext_acct_ours",
      currency: "eur",
      iban: { last_4 },
      account_owner_name: "nordwind gmbh",
    }
    const inner = fakeBridge({
      held: [theirs, ours],
      confirmed: transfer({
        destination: { payment_rail: "sepa", currency: "eur", external_account_id: ours.id },
      }),
    })
    const deposit = await preparePayout(request({ bridge: refusingDuplicate(inner.api) }))
    expect(deposit.payout.externalAccountId).toBe("ext_acct_ours")
  })

  it("takes the newest of two filings the provider describes identically", async () => {
    const last_4 = details().iban!.value.slice(-4)
    const twice = (id: string, created_at: string): ExternalAccount => ({
      id,
      currency: "eur",
      iban: { last_4 },
      account_owner_name: "Nordwind GmbH",
      created_at,
    })
    const newer = twice("ext_acct_newer", "2026-06-01T00:00:00Z")
    const inner = fakeBridge({
      held: [twice("ext_acct_older", "2026-01-01T00:00:00Z"), newer],
      confirmed: transfer({
        destination: { payment_rail: "sepa", currency: "eur", external_account_id: newer.id },
      }),
    })
    const deposit = await preparePayout(request({ bridge: refusingDuplicate(inner.api) }))
    expect(deposit.payout.externalAccountId).toBe("ext_acct_newer")
  })

  // Four digits are not a bank account, and the money is the payee's.
  it("refuses two matches the list says nothing else about, rather than pick one", async () => {
    const last_4 = details().iban!.value.slice(-4)
    const inner = fakeBridge({
      held: [
        { id: "ext_acct_a", currency: "eur", iban: { last_4 } },
        { id: "ext_acct_b", currency: "eur", iban: { last_4 } },
      ],
    })
    await expect(
      preparePayout(request({ bridge: refusingDuplicate(inner.api) })),
    ).rejects.toMatchObject({
      refusal: "payout provider already holds this account and will not file it twice",
      detail: "eur on sepa; searched 2, matched 2, and the list carries nothing to tell them apart",
    })
  })

  /** Bridge refusing to file the account twice, as it does once it already holds one. */
  function refusingDuplicate(api: BridgeApi): BridgeApi {
    return {
      ...api,
      async createExternalAccount() {
        throw new BridgeError(400, path, JSON.stringify({ code: "duplicate_external_account" }))
      },
    }
  }

  /** Bridge answering the account create with `body`, and never reaching the transfer. */
  function refusing(status: number, body: string, on: "account" | "transfer" = "account") {
    const inner = fakeBridge()
    const api: BridgeApi = {
      ...inner.api,
      async createExternalAccount(request, key) {
        if (on === "account") throw new BridgeError(status, path, body)
        return inner.api.createExternalAccount(request, key)
      },
      async createTransfer(request, key) {
        if (on === "transfer") throw new BridgeError(status, "/transfers", body)
        return inner.api.createTransfer(request, key)
      },
    }
    return { api, calls: inner.calls }
  }

  it("reads the code, the sentence and the requirement links out of a JSON body", () => {
    const err = new BridgeError(403, path, endorsement)
    expect(err.code).toBe("endorsement_requirements_not_met")
    expect(err.detail).toMatch(/SEPA\/Euro/)
    expect(err.requirements).toEqual({
      kyc_with_proof_of_address: "https://bridge.example/kyc/abc",
    })
    expect(err.message).toBe(
      `bridge ${path} answered 403: endorsement_requirements_not_met: ${
        JSON.parse(endorsement).message
      }; requires kyc_with_proof_of_address`,
    )
    // The link is for the operator, not the log line.
    expect(err.message).not.toContain("https://")
  })

  it("keeps the refused keys and their reasons, and caps a body it cannot read", () => {
    const err = new BridgeError(400, path, notEnabled)
    expect(err.parameters).toEqual({
      account_type: "not enabled for your account. Please contact Bridge",
    })
    expect(err.message).toContain("account_type: not enabled for your account")

    const opaque = new BridgeError(502, path, "x".repeat(500))
    expect(opaque.code).toBeNull()
    expect(opaque.message.length).toBeLessThan(300)
  })

  it("refuses a rail Bridge has not endorsed the customer for, naming what it asks", async () => {
    const bridge = refusing(403, endorsement)
    const outcome = preparePayout(request({ bridge: bridge.api }))
    await expect(outcome).rejects.toBeInstanceOf(PayoutRefused)
    await expect(outcome).rejects.toMatchObject({
      refusal: "payout provider has not enabled this rail for the account",
      detail: "eur on sepa; requires kyc_with_proof_of_address",
    })
    expect(bridge.calls.transfers).toHaveLength(0)
  })

  it("refuses an account type Bridge has not switched on, in Bridge's words", async () => {
    const bridge = refusing(400, notEnabled)
    await expect(
      preparePayout(
        request({
          bridge: bridge.api,
          currency: "GBP",
          details: {
            ...details(),
            iban: undefined,
            ukAccount: { accountNumber: "12345678", sortCode: "20-00-00" },
          },
        }),
      ),
    ).rejects.toMatchObject({
      refusal: "payout provider has not enabled this rail for the account",
      detail:
        "gbp on faster_payments; account_type: not enabled for your account. Please contact Bridge",
    })
  })

  it("refuses the same way when the endorsement stops the transfer instead", async () => {
    const bridge = refusing(403, endorsement, "transfer")
    await expect(preparePayout(request({ bridge: bridge.api }))).rejects.toMatchObject({
      refusal: "payout provider has not enabled this rail for the account",
    })
  })

  it("refuses an account Bridge already holds, rather than answering an internal error", async () => {
    const duplicate = JSON.stringify({
      code: "duplicate_external_account",
      message:
        "An external account with the same information has already been added for this customer",
    })
    await expect(
      preparePayout(request({ bridge: refusing(400, duplicate).api })),
    ).rejects.toMatchObject({
      refusal: "payout provider already holds this account and will not file it twice",
      detail: "eur on sepa; searched 0, matched 0",
    })
  })

  // A refused IBAN or a Bridge outage is not the account's standing: it stays a BridgeError.
  it.each([
    [
      "an invalid account number",
      400,
      JSON.stringify({ code: "invalid_parameters", source: { key: { iban: "is invalid" } } }),
    ],
    ["a Bridge outage", 503, "upstream unavailable"],
    [
      "a wrong-environment key",
      401,
      JSON.stringify({ code: "not_allowed", message: "Invalid credentials" }),
    ],
  ])("passes %s through untouched", async (_why, status, body) => {
    const outcome = preparePayout(request({ bridge: refusing(status, body).api }))
    await expect(outcome).rejects.toBeInstanceOf(BridgeError)
    await expect(outcome).rejects.not.toBeInstanceOf(PayoutRefused)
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
