import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { FrozenMetadataMigrationSource } from "../../../src/services/migration/FrozenMetadataMigrationSource.js"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const ROUTE = {
  executor: addr("e1"),
  sourcePortal: addr("51"),
  destinationPortal: addr("de"),
}

function fixture() {
  const make = (route: typeof ROUTE | null = ROUTE) =>
    new FrozenMetadataMigrationSource({
      runtime: { identity: "frozen", migration: route ?? undefined },
      owner: addr("0a"),
      destinationAsset: addr("55"),
      destination: {
        portal: ROUTE.destinationPortal,
        generation: { depositSIPAFactory: "0x01" },
        rollupVersion: 5n,
      },
      migration: { user: AztecAddress.ZERO, policy: {} },
    } as never)
  return { make }
}

describe("a source on the migration executor route", () => {
  it("refuses to run once the destination drops the route", () => {
    const f = fixture()
    expect(() => f.make(null)).toThrow(
      "A frozen source moves funds only through the destination's migration executor",
    )
  })
})
