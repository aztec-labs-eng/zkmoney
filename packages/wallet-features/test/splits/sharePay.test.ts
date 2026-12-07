/** Whether the account's own sends pay a share. */
import { expect, it } from "vitest"
import { linkSharePaid, shareSent } from "../../src/splits/sharePay"

const ID = "0xAbC1"

const send = (status: string, requestId?: string) => ({
  action: "send",
  status,
  ...(requestId && { requestId }),
})

it.each([
  { rows: [send("success", "0xabc1")], paid: true },
  { rows: [send("pending", ID)], paid: true },
  { rows: [send("failed", ID)], paid: false },
  { rows: [{ action: "receive", status: "success", requestId: ID }], paid: false },
  { rows: [send("success", "0xdef2"), send("success")], paid: false },
])("a send carrying the share's id pays it unless it failed: $rows", ({ rows, paid }) => {
  expect(shareSent(rows, ID)).toBe(paid)
})

const rows = (records: ReturnType<typeof send>[], read: "loaded" | "loading" | "failed") => ({
  records,
  loaded: read === "loaded",
  failed: read === "failed",
})

it.each([
  { tagged: undefined, sources: [rows([send("success", ID)], "loaded")], paid: true },
  { tagged: { status: "fulfilled" as const }, sources: [rows([], "loading")], paid: true },
  {
    tagged: undefined,
    sources: [rows([], "failed"), rows([send("pending", ID)], "loaded")],
    paid: true,
  },
  { tagged: undefined, sources: [rows([], "loaded"), rows([], "loaded")], paid: false },
  {
    tagged: { status: "pending" as const },
    sources: [rows([], "loaded"), rows([], "failed")],
    paid: undefined,
  },
  { tagged: undefined, sources: [rows([], "loaded"), rows([], "loading")], paid: undefined },
])(
  "a link share reads paid from its request or a send, and unknown while a source is unread: $paid",
  ({ tagged, sources, paid }) => {
    expect(linkSharePaid(tagged, sources, ID)).toBe(paid)
  },
)
