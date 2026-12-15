import { encode as cborEncode } from "cbor-x"
import { describe, expect, it } from "vitest"
import {
  decodePayDetails,
  encodePayDetails,
  methodsFor,
  type PayDetails,
  type PayMethod,
} from "../../src/core/payDetails/payDetailsCodec"

const rejected = expect.objectContaining({ code: "payDetails.invalid" })

const METHODS: PayMethod[] = [
  {
    id: 1,
    kind: "bank",
    country: "GB",
    name: "Joe Andrews",
    format: "gb",
    fields: { sortCode: "601613", account: "31926819" },
  },
  {
    id: 3,
    kind: "bank",
    country: "DE",
    name: "Joe Andrews",
    format: "iban",
    fields: { iban: "DE89370400440532013000" },
  },
  {
    id: 4,
    kind: "bank",
    country: "CZ",
    name: "Jan Novák",
    format: "czLocal",
    fields: { account: "19-2000145399", bankCode: "0800" },
  },
  { id: 5, kind: "app", app: "revolut", handle: "@joeandrews" },
  {
    id: 6,
    kind: "crypto",
    network: "solana",
    address: "4Nd1mYw4r9VY2z8Y5c8sFQyF4p9XZ1ZpQe7G5o7Z3s2T",
  },
  { id: 9, kind: "other", label: "Cash", details: "Hand it to me on Friday" },
]

const details: PayDetails = { lastId: 9, methods: METHODS }

describe("payDetailsCodec", () => {
  it("round-trips every kind of method, an absent optional field and a skipped id", () => {
    expect(decodePayDetails(encodePayDetails(details))).toEqual(details)
  })

  it("refuses an id past the last id, a repeated id, an empty field or too many methods", () => {
    const bad: PayDetails[] = [
      { lastId: 4, methods: METHODS },
      { lastId: 9, methods: [METHODS[3]!, METHODS[3]!] },
      { lastId: 9, methods: [{ ...METHODS[3]!, handle: "" } as PayMethod] },
      {
        lastId: 255,
        methods: Array.from({ length: 17 }, (_, i) => ({ ...METHODS[3]!, id: i + 1 })),
      },
    ]
    for (const record of bad) expect(() => encodePayDetails(record)).toThrow(rejected)
  })

  it("skips a method of a kind, a bank format or an app only a newer build knows", () => {
    const bytes = new Uint8Array(
      cborEncode([
        1,
        4,
        [
          [1, 2, 17, "@joeandrews"],
          [2, 9, "something new"],
          [3, 1, "GB", "Joe Andrews", 99, "x"],
          [4, 2, 99, "@joe"],
        ],
      ]),
    )
    expect(decodePayDetails(bytes)).toEqual({
      lastId: 4,
      methods: [{ id: 1, kind: "app", app: "revolut", handle: "@joeandrews" }],
    })
  })

  it("rejects a malformed record", () => {
    for (const value of [
      [2, 1, []],
      [1, 1],
      [1, 1, [[2, 2, 17, "@joe"]]],
      [
        1,
        2,
        [
          [1, 2, 17, "@joe"],
          [1, 2, 17, "@joe"],
        ],
      ],
      [1, 1, [[1, 1, "GB", "Joe", 3, "601613"]]],
      [1, 1, [[1, 3, 9, "0xabc"]]],
      "not a record",
    ]) {
      expect(() => decodePayDetails(new Uint8Array(cborEncode(value)))).toThrow(rejected)
    }
    expect(() => decodePayDetails(new Uint8Array([0xff, 0x00]))).toThrow(rejected)
  })

  it("picks a request's methods in the order it names them, and drops ones since removed", () => {
    expect(methodsFor(details, [5, 2, 1]).map((m) => m.id)).toEqual([5, 1])
  })
})
