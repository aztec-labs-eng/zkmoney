/** The page's action verdicts: front-core's, over what the page knows of an account. */
import type { ActionVerdict, WalletAction } from "@obsidion/front-core"
import { describe, expect, expectTypeOf, it } from "vitest"
import { accountActions, signedInReads } from "../src/app/actions"
import type { EngineAction, EngineVerdict } from "../src/protocol"

describe("the account's actions", () => {
  it("names front-core's actions and verdicts, which the app cannot import", () => {
    expectTypeOf<EngineAction>().toEqualTypeOf<WalletAction>()
    expectTypeOf<EngineVerdict>().toEqualTypeOf<ActionVerdict>()
  })

  it("opens every action for an account a sign-in opened", () => {
    expect(accountActions(signedInReads(`0x${"1f".repeat(32)}`)).get()).toEqual({
      send: "open",
      receive: "open",
      deposit: "open",
      withdraw: "open",
      link: "open",
      requests: "open",
      savings: "open",
      claim: "open",
    })
  })
})
