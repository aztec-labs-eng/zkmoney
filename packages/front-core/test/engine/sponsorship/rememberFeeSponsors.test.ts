// @vitest-environment node
import { describe, expect, it } from "vitest"

import type { ClaimSponsorContext } from "@obsidion/sdk"
import { RAIL_REGISTERED, RAIL_VOUCHER } from "../../../src/engine/sponsorship/rails"
import { rememberFeeSponsors } from "../../../src/engine/sponsorship/sponsorAccounts"

const address = (s: string) => ({ toString: () => s } as never)

describe("rememberFeeSponsors", () => {
  it("remembers the instance and payer it last picked for an account on the registered rail", async () => {
    const picks: Partial<ClaimSponsorContext>[] = [
      { fpcAddress: address("0xregistered"), payer: address("0xpayer") },
      { fpcAddress: address("0xpinned") },
      { fpcAddress: address("0xvoucher") },
    ]
    const sponsors = rememberFeeSponsors(async () => picks.shift() as ClaimSponsorContext)
    const me = address("0xme")
    const deps = { account: { getAddress: () => me } } as never
    expect(sponsors.lastFeeSponsor(me)).toBeUndefined()

    await sponsors.context(deps, RAIL_REGISTERED)
    // A batch pinned to another deployment, or on another rail, is sponsored elsewhere once.
    await sponsors.context(deps, RAIL_REGISTERED, { tuple: {} as never })
    await sponsors.context(deps, RAIL_VOUCHER)

    const last = sponsors.lastFeeSponsor(me)
    expect(String(last?.fpcAddress)).toBe("0xregistered")
    expect(String(last?.payer)).toBe("0xpayer")
    expect(sponsors.lastFeeSponsor(address("0xother"))).toBeUndefined()
  })
})
