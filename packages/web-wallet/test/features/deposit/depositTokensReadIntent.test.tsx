/** Guard: a stale intent's token read never shows after the intent changes. */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { SipaIntentName } from "@obsidion/core/oxide"
import {
  useDepositTokensRead,
  type DepositTokens,
} from "../../../src/features/sipa/loadDepositFacts"
import { singleToken } from "../../support/depositTokens"
import { openTestSession } from "../../support/session"
import { closeSession } from "../../../src/session/session"

const DEPOSIT = singleToken("0x00000000000000000000000000000000000000d1", "DAI")
const REGISTRATION = singleToken("0x00000000000000000000000000000000000000e2", "USDC")

describe("useDepositTokensRead", () => {
  beforeEach(() => void openTestSession())
  afterEach(closeSession)

  it("drops an earlier intent's tokens once the intent changes, until its own read lands", async () => {
    const pending = new Map<SipaIntentName, (tokens: DepositTokens) => void>()
    const load = (intent: SipaIntentName) =>
      new Promise<DepositTokens>((resolve) => pending.set(intent, resolve))
    let shown: DepositTokens | undefined
    function Reader({ intent }: { intent: SipaIntentName }) {
      shown = useDepositTokensRead(intent, load).tokens
      return null
    }
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(<Reader intent="deposit" />))
    // The deposit read lands, then the registration is found owed.
    await act(async () => pending.get("deposit")!(DEPOSIT))
    expect(shown).toBe(DEPOSIT)
    await act(async () => root.render(<Reader intent="registration" />))
    expect(shown).toBeUndefined()
    await act(async () => pending.get("registration")!(REGISTRATION))
    expect(shown).toBe(REGISTRATION)
    act(() => root.unmount())
  })
})
