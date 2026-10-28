/** A group pot seats a joined member from their join, anyone else from their published key, and
 *  waits only on members with neither. */
import { describe, expect, it } from "vitest"
import { groupPotSeats } from "../../../src/features/group/groupPotSeats"

const KEY = (n: string) => `0x${n.repeat(128)}`
const ADDR = (n: string) => `0x${n.repeat(64)}`

describe("groupPotSeats", () => {
  it("seats a joined member at the key and address their join stated", () => {
    const joined = { tag: "bob", address: ADDR("b"), signerPubkey: KEY("b") }
    // A published key never overrides what the join delivered.
    const { seats, waiting } = groupPotSeats([joined], {
      bob: { l2Address: ADDR("9"), pubkey: KEY("9") },
    })
    expect(seats).toEqual([{ tag: "bob", address: ADDR("b"), signerPubkey: KEY("b") }])
    expect(waiting).toEqual([])
  })

  it("seats a member who never joined from the key beside their name", () => {
    const { seats, waiting } = groupPotSeats([{ tag: "carol" }], {
      carol: { l2Address: ADDR("c"), pubkey: KEY("c") },
    })
    expect(seats).toEqual([{ tag: "carol", address: ADDR("c"), signerPubkey: KEY("c") }])
    expect(waiting).toEqual([])
  })

  it("waits on members with neither, keeping roster order for the rest", () => {
    const members = [
      { tag: "bob", address: ADDR("b"), signerPubkey: KEY("b") },
      { tag: "dave" },
      { tag: "carol", signerPubkey: KEY("c") },
    ]
    const { seats, waiting } = groupPotSeats(members, {
      carol: { l2Address: ADDR("c"), pubkey: KEY("c") },
    })
    expect(seats.map((s) => s.tag)).toEqual(["bob", "carol"])
    expect(waiting).toEqual([{ tag: "dave" }])
  })
})
