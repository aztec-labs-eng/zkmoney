import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { resolveBlocklistDomain, seedBlocklist } from "../../src/db/seed/blocklist.js"
import { RESERVED_NAME_GROUPS } from "../../src/db/seed/reservedNames.js"
import { isRegistrableTag } from "../../src/db/seed/tagShape.js"
import { composeWireNameHash } from "../../src/db/seed/wireNameHash.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"

// Same vector as front-core's RegistryTagResolver.test.ts: the seed must hash exactly as the wallet does.
const ENS_DOMAIN = "oxidestaging.eth"
const ALICE_NAME_HASH = "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd"

const pool = createPool()
const store = new PgNamePolicyStore(pool)
const NOW = Math.floor(Date.now() / 1000)

beforeEach(async () => {
  await pool.query("TRUNCATE name_blocklist")
  await pool.query("TRUNCATE name_reservations")
})

afterAll(async () => {
  await pool.end()
})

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

  it("blocks a seeded name for the gate and is idempotent", async () => {
    const first = await seedBlocklist(pool, ENS_DOMAIN)
    expect(first.skipped).toEqual([])
    expect(first.inserted).toBe(first.names)
    expect(first.names).toBeGreaterThan(3000)

    expect(await store.checkAvailability(composeWireNameHash("admin", ENS_DOMAIN), NOW)).toEqual({
      status: "blocked",
      blocked: true,
    })
    expect(
      await store.checkAvailability(composeWireNameHash("vitalikbuterin", ENS_DOMAIN), NOW),
    ).toEqual({ status: "blocked", blocked: true })
    expect(
      await store.checkAvailability(composeWireNameHash("unseeded-tag-7", ENS_DOMAIN), NOW),
    ).toEqual({ status: "available", blocked: false })
    // A row under another domain never matches this deployment's claims.
    expect(await store.checkAvailability(composeWireNameHash("admin", "zk.money"), NOW)).toEqual({
      status: "available",
      blocked: false,
    })

    const again = await seedBlocklist(pool, ENS_DOMAIN)
    expect(again.inserted).toBe(0)
    expect(again.names).toBe(first.names)
  })

  it("takes the domain from ENS_DOMAIN and refuses to guess without a profile", async () => {
    expect(await resolveBlocklistDomain({ ENS_DOMAIN: " zk.money " })).toBe("zk.money")
    expect(await resolveBlocklistDomain({})).toBeUndefined()
  })
})
