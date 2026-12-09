// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ObsidionWallet, SponsoredRelay } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import { relayArtifacts, sponsoredRelays } from "../../../src/engine/relay/sponsoredRelays"

const RELAY = { sponsor: `0x${"50".repeat(32)}`, ledger: `0x${"1e".repeat(32)}` }
const ALICE = AztecAddress.fromBigIntUnsafe(1n)
const BOB = AztecAddress.fromBigIntUnsafe(2n)
const client = {} as PublicClient
const MISSING = new Error("sponsor not found")

/** A registry over a `register` that counts its registrations and fails the first `failures`. */
function registry(failures = 0) {
  const registered: unknown[][] = []
  const relays = sponsoredRelays(
    () => client,
    relayArtifacts,
    async (...args) => {
      registered.push(args)
      if (registered.length <= failures) throw MISSING
      return { sponsor: { id: registered.length }, user: args[3], l1Client: args[4] } as never
    },
  )
  return { relays, registered }
}

describe("sponsoredRelays", () => {
  it("registers a wallet's relay contracts once, and hands each ask its own payer", async () => {
    const { relays, registered } = registry()
    const wallet = {} as ObsidionWallet

    const [first, second] = await Promise.all([
      relays(wallet, RELAY, ALICE),
      relays(wallet, RELAY, BOB),
    ])

    expect(registered).toHaveLength(1)
    expect(registered[0]!.slice(0, 3)).toEqual([wallet, RELAY, relayArtifacts])
    expect(registered[0]![4]).toBe(client)
    expect([first.user, second.user]).toEqual([ALICE, BOB])
    expect(first.sponsor).toBe(second.sponsor)
  })

  it("registers again for another wallet and for another deployment's contracts", async () => {
    const { relays, registered } = registry()
    const wallet = {} as ObsidionWallet

    await relays(wallet, RELAY, ALICE)
    await relays({} as ObsidionWallet, RELAY, ALICE)
    await relays(wallet, { ...RELAY, sponsor: `0x${"51".repeat(32)}` }, ALICE)

    expect(registered).toHaveLength(3)
  })

  it("fails an ask whose registration fails, and registers again on the next", async () => {
    const { relays, registered } = registry(1)
    const wallet = {} as ObsidionWallet

    await expect(relays(wallet, RELAY, ALICE)).rejects.toBe(MISSING)
    const relay: SponsoredRelay = await relays(wallet, RELAY, ALICE)

    expect(relay.user).toBe(ALICE)
    expect(registered).toHaveLength(2)
  })
})
