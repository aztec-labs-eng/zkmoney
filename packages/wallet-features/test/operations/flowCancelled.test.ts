import { WalletError } from "@obsidion/core/errors"
import { expect, it } from "vitest"
import { flowCancelled } from "../../src/operations/flowCancelled"

const closedPrompt = Object.assign(new Error("The prompt was closed"), { name: "NotAllowedError" })

const cancelled = flowCancelled({ passkey: { isCancelled: (error) => error === closedPrompt } })

it.each([
  ["a passkey prompt the front says was closed", closedPrompt, true],
  ["a cancel", new WalletError("aborted", "Cancelled"), true],
  ["an error that only says it was cancelled", new Error("Cancelled"), false],
  ["any other failure", new Error("The node refused the transaction"), false],
  ["a thrown value that is not an error", "Cancelled", false],
])("reads %s as cancelled: %s", (_, error, expected) => {
  expect(cancelled(error)).toBe(expected)
})
