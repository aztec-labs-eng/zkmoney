import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import {
  decodePayDetails,
  encodePayDetails,
  methodsFor,
  PAY_FIELD_MAX,
  PayDetailsDecodeError,
  PayDetailsEncodeError,
  type PayDetails,
  type PayMethod,
} from "../../src/index.js"

const methods: PayMethod[] = [
  { id: 1, kind: "iban", name: "Joe Andrews", iban: "GB29NWBK60161331926819", bic: "NWBKGB2L" },
  { id: 2, kind: "iban", name: "Jan Benes", iban: "CZ6508000000192000145399" },
  { id: 3, kind: "usBank", name: "Joe Andrews", routing: "021000021", account: "000123456789" },
  {
    id: 4,
    kind: "bank",
    name: "Joe Andrews",
    country: "GB",
    details: "Sort code 60-16-13, account 31926819",
  },
  { id: 5, kind: "revolut", handle: "@joeandrews" },
  { id: 6, kind: "venmo", handle: "@joe-andrews" },
  { id: 7, kind: "paypal", handle: "paypal.me/joeandrews" },
  { id: 8, kind: "crypto", network: "evm", address: "0x3333333333333333333333333333333333333333" },
  { id: 9, kind: "other", label: "Wise", details: "@joea" },
]

describe("payDetailsCodec", () => {
  it("round-trips every kind of method", () => {
    const details: PayDetails = { lastId: 12, methods }
    expect(decodePayDetails(encodePayDetails(details))).toEqual(details)
  })

  it("refuses an id outside 1-255 or past the last id, a repeated id, an empty or overlong field", () => {
    const iban = methods[0] as Extract<PayMethod, { kind: "iban" }>
    for (const bad of [
      [{ ...iban, id: 0 }],
      [{ ...iban, id: 256 }],
      [{ ...iban, id: 13 }],
      [iban, { ...iban }],
      [{ ...iban, name: "" }],
      [{ ...iban, iban: "G".repeat(PAY_FIELD_MAX.iban + 1) }],
    ]) {
      expect(() => encodePayDetails({ lastId: 12, methods: bad })).toThrow(PayDetailsEncodeError)
    }
  })

  it("refuses a record that would not fit the link record", () => {
    const long = Array.from(
      { length: 8 },
      (_, i): PayMethod => ({
        id: i + 1,
        kind: "other",
        label: "Bank",
        details: "x".repeat(PAY_FIELD_MAX.details),
      }),
    )
    expect(() => encodePayDetails({ lastId: 8, methods: long })).toThrow(PayDetailsEncodeError)
  })

  it("skips a method of a kind only a newer build knows", () => {
    const bytes = new Uint8Array(
      cborEncode([
        1,
        2,
        [
          [1, 5, "@joe"],
          [2, 99, "later"],
        ],
      ]),
    )
    expect(decodePayDetails(bytes)).toEqual({
      lastId: 2,
      methods: [{ id: 1, kind: "venmo", handle: "@joe" }],
    })
  })

  it("rejects a malformed record", () => {
    for (const value of [
      [2, 0, []],
      [1, []],
      [1, 256, []],
      [1, 1, [[2, 5, "@a"]]],
      [1, 1, [[1, 5]]],
      [1, 1, [[1, 5, ""]]],
      [1, 1, [[1, 7, 9, "0xabc"]]],
      [
        1,
        1,
        [
          [1, 5, "@a"],
          [1, 6, "@b"],
        ],
      ],
      [1, 1, [[0, 5, "@a"]]],
      { 1: 1 },
    ]) {
      expect(() => decodePayDetails(new Uint8Array(cborEncode(value)))).toThrow(
        PayDetailsDecodeError,
      )
    }
    expect(() => decodePayDetails(Uint8Array.from([0xff, 0x00]))).toThrow(PayDetailsDecodeError)
  })

  it("picks a request's methods in the order it names them and drops ones since removed", () => {
    expect(methodsFor({ lastId: 12, methods }, [6, 42, 1]).map((m) => m.id)).toEqual([6, 1])
  })
})
