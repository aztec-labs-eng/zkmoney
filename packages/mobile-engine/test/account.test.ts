// The account's registered rail, which the action verdict holds the account's payments on.
import { createPace } from "@obsidion/core/cadence"
import { fixed, memoryStore, queries, RegistrationPendingError } from "@obsidion/front-core"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { railPendingFor } from "../src/app/account"
import { accountActions } from "../src/app/actions"

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A named account whose payments pay through a sponsor that refuses with `refusal` until `admit()`. */
function account(refusal: Error) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now: Date.now })
  let admitted = false
  const sponsor = async () => {
    if (!admitted) throw refusal
    return {} as ClaimSponsorContext
  }
  const actions = accountActions({
    address: `0x${"1f".repeat(32)}`,
    name: memoryStore<string | undefined>("ada").readonly,
    registration: {
      gates: memoryStore({ claimPending: false, depositOwed: false }).readonly,
    } as never,
    railPending: railPendingFor(
      query,
      {
        wallet: fixed("wallet", { node: {} } as ObsidionWallet),
        account: fixed("account", {} as ObsidionAccount),
        contractService: fixed("contractService", {} as ContractService),
      },
      sponsor,
    ),
  })
  /** The verdicts of the actions the rail holds. */
  const payments = () => {
    const { send, withdraw, link } = actions.get()
    return { send, withdraw, link }
  }
  return { actions, payments, pace, admit: () => void (admitted = true) }
}

const all = (verdict: string) => ({ send: verdict, withdraw: verdict, link: verdict })

describe("the account's rail", () => {
  it("holds the payments while their sponsor waits on the registration, then frees them", async () => {
    const a = account(new RegistrationPendingError({ pending: "message" }))
    const off = a.actions.subscribe(() => {})
    expect(a.payments()).toEqual(all("checking"))
    await settle()
    expect(a.payments()).toEqual(all("registering"))

    a.admit()
    a.pace.wake()
    await settle()
    expect(a.payments()).toEqual(all("open"))
    off()
  })

  it("keeps the payments held while their sponsor cannot be read", async () => {
    const a = account(new Error("node unreachable"))
    const off = a.actions.subscribe(() => {})
    await settle()
    a.pace.wake()
    await settle()
    expect(a.payments()).toEqual(all("registering"))
    off()
  })
})
