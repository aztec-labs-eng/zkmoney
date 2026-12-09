// @vitest-environment node
/** The requester's ways to be paid, as a payer on their link reads and pays them. */
import type { PayDetails, RequestInlinePacket } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  linkPayMethods,
  payMethodPage,
  payMethodRow,
  requestAsk,
  type PayAsk,
} from "../../../src/flows/requests/payMethods"
import copy from "../../../src/requests/payMethods.copy"

const NOTE = "Rent for March"
const HOLDER = "Joe Andrews"
const SEED = `0x${"0c".repeat(16)}`

const DETAILS: PayDetails = {
  lastId: 3,
  methods: [
    {
      id: 1,
      kind: "bank",
      country: "GB",
      name: HOLDER,
      format: "gb",
      fields: { sortCode: "601613", account: "31926819" },
    },
    { id: 2, kind: "app", app: "revolut", handle: "@joeandrews" },
    { id: 3, kind: "app", app: "pix", handle: "joe@example.com" },
  ],
}
const [bank, revolut, pix] = DETAILS.methods

const named = (code: string) => `country ${code}`

const ASK: PayAsk = { tag: "honktheg00se", decimals: 6, amountAtomic: 31_000_000n, note: NOTE }

const packet = (over: Partial<RequestInlinePacket> = {}): RequestInlinePacket => ({
  requestId: `0x${"5a".repeat(32)}`,
  requesterTag: "honktheg00se",
  amountAtomic: 25_000_000n,
  tokenDecimals: 6,
  networkId: "",
  ...over,
})

describe("the ways a link shows", () => {
  it("lists the ways the link names, in its order, leaving out any the record lost", () => {
    expect(linkPayMethods({ seed: SEED, methods: [2, 9, 1] }, DETAILS).map((m) => m.id)).toEqual([
      2, 1,
    ])
  })

  it("shows none for a link that names none, or a record not read", () => {
    expect(linkPayMethods(undefined, DETAILS)).toEqual([])
    expect(linkPayMethods({ seed: SEED, methods: [1] }, null)).toEqual([])
  })
})

describe("a way's row", () => {
  const account = (country: string, format: string, fields: Record<string, string>) =>
    ({ id: 9, kind: "bank", country, name: HOLDER, format, fields } as never)

  it("says SEPA only for an IBAN in a SEPA country, and Local for a country's own format", () => {
    const body = (method: never) => payMethodRow(method, named).body
    expect(body(account("DE", "iban", { iban: "DE89370400440532013000" }))).toBe(copy.bankSepa)
    expect(body(account("CZ", "czLocal", { account: "2000145399", bankCode: "0800" }))).toBe(
      copy.bankSepa,
    )
    expect(body(bank as never)).toBe(copy.bankLocal)
    expect(body(account("SA", "iban", { iban: "SA0380000000608010167519" }))).toBe(copy.bankBody)
    expect(body(account("AQ", "local", { details: "Station bank 12" }))).toBe(copy.bankBody)
  })
})

describe("a way's page", () => {
  it("copies a bank's details as stored, shows them as the bank prints them, and the note as the reference", () => {
    const page = payMethodPage(ASK, bank!, named)
    expect(page.details.map(({ shown, value }) => [shown, value])).toEqual([
      [named("GB"), undefined],
      [HOLDER, HOLDER],
      ["60-16-13", "601613"],
      ["31926819", "31926819"],
      [NOTE, NOTE],
    ])
    expect(page.open).toBeUndefined()
  })

  it("adds the IBAN a Czech account converts to, for a payer abroad", () => {
    const cz = {
      id: 4,
      kind: "bank",
      country: "CZ",
      name: HOLDER,
      format: "czLocal",
      fields: { account: "2000145399", bankCode: "0800" },
    } as const
    expect(payMethodPage(ASK, cz, named).details.map(({ value }) => value)).toEqual([
      undefined,
      HOLDER,
      "2000145399",
      "0800",
      "CZ7908000000002000145399",
      NOTE,
    ])
  })

  it("opens an app's own pay page for the handle, where the app has one", () => {
    expect(payMethodPage(ASK, revolut!, named).open?.href).toBe("https://revolut.me/joeandrews")
    expect(payMethodPage(ASK, pix!, named).open).toBeUndefined()
  })

  it("asks a request link's amount, and none on a link for any amount", () => {
    const asked = payMethodPage(requestAsk(packet({ note: NOTE })), revolut!, named)
    expect(asked.details.map(({ value }) => value)).toEqual(["@joeandrews", "25.00", NOTE])
    const any = payMethodPage(requestAsk(packet({ amountAtomic: 0n })), revolut!, named)
    expect(any.details.map(({ value }) => value)).toEqual(["@joeandrews"])
  })

  it("reads a legacy link's amount as 6-dp", () => {
    const legacy = packet({ amountAtomic: 12_340_000n, tokenDecimals: undefined })
    expect(payMethodPage(requestAsk(legacy), revolut!, named).details[1]?.value).toBe("12.34")
  })
})
