/** Whether the account's own sends pay a share. */
import { expect, it } from "vitest"
import { shareSent } from "../../src/splits/sharePay"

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
