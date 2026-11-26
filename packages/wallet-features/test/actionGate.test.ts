import { describe, expect, it } from "vitest"
import { actionWaitNotice } from "../src/actionGate"
import {
  balanceMovingCopy,
  linkWaitsCopy,
  savingsWaitsCopy,
} from "../src/backupPasskey/backupPasskeyCopy"

describe("a press that waits", () => {
  it("says why a press waits on a backup passkey, and nothing for any other verdict", () => {
    expect(actionWaitNotice("send", "moving")).toBe(balanceMovingCopy)
    expect(actionWaitNotice("savings", "moving")).toBe(balanceMovingCopy)
    expect(actionWaitNotice("savings", "backup")).toBe(savingsWaitsCopy)
    expect(actionWaitNotice("link", "backup")).toBe(linkWaitsCopy)
    for (const verdict of [
      "open",
      "name",
      "home",
      "upgrade",
      "holding",
      "checking",
      "registering",
      "refund",
    ] as const)
      expect(actionWaitNotice("link", verdict)).toBeUndefined()
  })
})
