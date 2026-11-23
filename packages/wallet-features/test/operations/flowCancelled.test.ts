import { expect, it } from "vitest"
import { flowCancelled } from "../../../src/features/operations/flowCancelled"

const closedPrompt = Object.assign(new Error("The prompt was closed"), { name: "NotAllowedError" })

const cancelled = flowCancelled({ passkey: { isCancelled: (error) => error === closedPrompt } })

it.each([
  ["a passkey prompt the front says was closed", closedPrompt, true],
  ["a cancel", new Error("Cancelled"), true],
  ["any other failure", new Error("The node refused the transaction"), false],
  ["a thrown value that is not an error", "Cancelled", false],
])("reads %s as cancelled: %s", (_, error, expected) => {
  expect(cancelled(error)).toBe(expected)
})
