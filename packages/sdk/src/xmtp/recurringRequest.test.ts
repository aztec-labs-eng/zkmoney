import { describe, it, expect } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  AztecPaymentRequestCodec,
  AztecPaymentRequestContentSchema,
  buildRecurringRequest,
  buildRecurringStatus,
  recurringPeriodRequestId,
  RECURRING_REQUEST_MAX_PERIODS,
} from "./index.js"

const SERIES = "0x" + "0a".repeat(31)
const token = { address: "0xDEADbeef", symbol: "DAI", decimals: 18 }

function series(overrides: Record<string, unknown> = {}) {
  return buildRecurringRequest({
    seriesId: SERIES,
    requesterTag: "alice",
    amountAtomic: 1500n * 10n ** 18n,
    token,
    networkId: "0x1234",
    interval: { unit: "month", every: 1 },
    startAt: Date.UTC(2026, 0, 31),
    count: 12,
    ...overrides,
  })
}

describe("recurring-request payload", () => {
  it("round-trips through the codec", () => {
    const codec = new AztecPaymentRequestCodec()
    const content = series({ note: "Rent" })
    const encoded = codec.encode(content)
    expect(codec.decode(encoded)).toEqual(content)
    expect(codec.fallback(content)).toBe("Recurring payment request")
    expect(content).toMatchObject({ token: "0xdeadbeef", amountAtomic: "1500000000000000000000" })
  })

  it("rejects a zero amount, a bad interval and too many periods", () => {
    expect(() => series({ amountAtomic: "0" })).toThrow()
    expect(() => series({ interval: { unit: "day", every: 1 } })).toThrow()
    expect(() => series({ interval: { unit: "week", every: 0 } })).toThrow()
    expect(() => series({ count: RECURRING_REQUEST_MAX_PERIODS + 1 })).toThrow()
  })

  it("leaves out absent optional fields", () => {
    const content = series({ count: undefined })
    expect("count" in content).toBe(false)
    expect("endsAt" in content).toBe(false)
    expect("note" in content).toBe(false)
  })

  it("builds each status signal", () => {
    for (const status of ["subscribed", "declined", "cancelled"] as const) {
      const content = buildRecurringStatus({ seriesId: SERIES, networkId: "0x1234", status })
      expect(content).toEqual({
        kind: "recurring-status",
        seriesId: SERIES,
        networkId: "0x1234",
        status,
      })
      expect(new AztecPaymentRequestCodec().fallback(content)).toBe("Recurring request update")
    }
    expect(() =>
      AztecPaymentRequestContentSchema.parse({
        kind: "recurring-status",
        seriesId: SERIES,
        networkId: "0x1234",
        status: "paused",
      }),
    ).toThrow()
  })
})

describe("recurringPeriodRequestId", () => {
  it("is stable, distinct per period and per series, and a field", () => {
    const first = recurringPeriodRequestId(SERIES, 0)
    expect(first).toBe(recurringPeriodRequestId(SERIES, 0))
    expect(first).not.toBe(recurringPeriodRequestId(SERIES, 1))
    expect(first).not.toBe(recurringPeriodRequestId("0x" + "0b".repeat(31), 0))
    expect(first).toMatch(/^0x[0-9a-f]{64}$/)
    expect(Fr.fromHexString(first).toString()).toBe(first)
    // Pinned: payer and payee wallets of every version must derive the same id.
    expect(first).toMatchInlineSnapshot(
      `"0x00a421784bb0090787fa80892c78ae16738f166ce8f09b32660b8c7b09d11a77"`,
    )
  })

  it("rejects an index outside the period range", () => {
    expect(() => recurringPeriodRequestId(SERIES, -1)).toThrow(RangeError)
    expect(() => recurringPeriodRequestId(SERIES, 1.5)).toThrow(RangeError)
    expect(() => recurringPeriodRequestId(SERIES, RECURRING_REQUEST_MAX_PERIODS)).toThrow(
      RangeError,
    )
  })
})
