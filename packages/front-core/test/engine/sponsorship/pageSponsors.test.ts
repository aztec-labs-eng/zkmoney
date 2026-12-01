// @vitest-environment node
import { describe, expect, it } from "vitest"

import type { ClaimSponsorContext } from "@obsidion/sdk"
import { RAIL_REGISTERED, RAIL_VOUCHER } from "../../../src/engine/sponsorship/rails"
import { rememberRides } from "../../../src/engine/sponsorship/sponsorAccounts"

const address = (s: string) => ({ toString: () => s } as never)

describe("rememberRides", () => {
  it("remembers the instance and payer it last picked for an account on the registered rail", async () => {
    const picks: Partial<ClaimSponsorContext>[] = [
      { fpcAddress: address("0xretired"), payer: address("0xpayer") },
      { fpcAddress: address("0xpinned") },
      { fpcAddress: address("0xvoucher") },
    ]
    const sponsors = rememberRides(async () => picks.shift() as ClaimSponsorContext)
    const me = address("0xme")
    const deps = { account: { getAddress: () => me } } as never
    expect(sponsors.ridden(me)).toBeUndefined()

    await sponsors.context(deps, RAIL_REGISTERED)
    // A batch pinned to another deployment, or on another rail, rides elsewhere once.
    await sponsors.context(deps, RAIL_REGISTERED, { tuple: {} as never })
    await sponsors.context(deps, RAIL_VOUCHER)

    const ride = sponsors.ridden(me)
    expect(String(ride?.fpcAddress)).toBe("0xretired")
    expect(String(ride?.payer)).toBe("0xpayer")
    expect(sponsors.ridden(address("0xother"))).toBeUndefined()
  })
})
