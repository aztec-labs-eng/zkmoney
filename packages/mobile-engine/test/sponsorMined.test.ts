// What the page notes once a sponsored batch lands: the subscribe it carried and its FPC's refuel check.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createPace } from "@obsidion/core/cadence"
import {
  createSubscriptionChecks,
  memoryStore,
  queries,
  subscriptionKey,
} from "@obsidion/front-core/headless"
import type { ClaimSponsorContext, FpcRefuelTarget, ObsidionAccount } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { sponsorMined } from "../src/app/sponsorMined"

const ACCOUNT = {
  getAddress: () => AztecAddress.fromStringUnsafe(`0x${"1a".repeat(32)}`),
} as unknown as ObsidionAccount
const FPC = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)
const ARTIFACT = { name: "ClaimFPC" }

const sponsor = (subscribes: boolean) =>
  ({
    fpcAddress: FPC,
    fpcArtifact: ARTIFACT,
    railId: 1,
    ...(subscribes && { subscribe: { gate: { kind: "registration" } } }),
  } as unknown as ClaimSponsorContext)

const owedNothing = () => memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())

function page() {
  const subscriptions = createSubscriptionChecks(
    queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
  )
  const owed = owedNothing()
  /** Whether the next batch asks the chain for the account's note again. */
  const asksAgain = async () => {
    let asked = false
    const key = subscriptionKey(ACCOUNT, FPC, 1)
    await subscriptions
      .held({ toString: () => key, read: () => ((asked = true), Promise.resolve(false)) })
      .read()
    return asked
  }
  return { owed, asksAgain, mined: sponsorMined({ subscriptions, account: ACCOUNT, owed }) }
}

describe("a sponsored batch that landed", () => {
  it.each([
    { name: "carried a subscribe", subscribes: true, asksAgain: false },
    { name: "rode a held note", subscribes: false, asksAgain: true },
  ])(
    "owes its FPC a refuel check, and notes the subscribe only when it $name",
    async ({ subscribes, asksAgain }) => {
      const p = page()
      p.mined(sponsor(subscribes))
      expect([...p.owed.get().values()]).toEqual([{ address: FPC, artifact: ARTIFACT }])
      expect(await p.asksAgain()).toBe(asksAgain)
    },
  )

  it("never fails the batch when its bookkeeping fails", () => {
    const mined = sponsorMined({
      subscriptions: {
        landed: () => {
          throw new Error("full")
        },
      },
      account: ACCOUNT,
      owed: owedNothing(),
    })
    expect(() => mined(sponsor(true))).not.toThrow()
  })
})
