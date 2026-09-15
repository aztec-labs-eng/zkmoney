import { describe, expect, it } from "vitest"
import { composeWireNameHash } from "../src/db/seed/wireNameHash.js"
import { isRegistrableTag } from "../src/db/seed/tagShape.js"
import { RESERVED_NAME_GROUPS } from "../src/db/seed/reservedNames.js"

// Same vector as front-core's RegistryTagResolver.test.ts: the seed must hash exactly as the wallet does.
const ENS_DOMAIN = "oxidestaging.eth"
const ALICE_NAME_HASH = "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd"

describe("blocklist seed", () => {
  it("hashes a tag to the wallet's wire node", () => {
    expect(composeWireNameHash("alice", ENS_DOMAIN)).toBe(ALICE_NAME_HASH)
    expect(composeWireNameHash(" Alice ", ENS_DOMAIN)).toBe(ALICE_NAME_HASH)
    expect(composeWireNameHash("alice.oxidestaging.eth", ENS_DOMAIN)).toBe(ALICE_NAME_HASH)
  })

  it("lists only registrable tags, so every row can match a claim", () => {
    const unregistrable = RESERVED_NAME_GROUPS.flatMap((g) =>
      g.names.map((n) => n.trim().toLowerCase()).filter((n) => !isRegistrableTag(n)),
    )
    expect(unregistrable).toEqual([])
  })
})
