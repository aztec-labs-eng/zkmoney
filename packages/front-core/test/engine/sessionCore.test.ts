import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { createCatchUp } from "../../src/engine/store/catchUp"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { loadRecords } from "../../src/engine/store/persistentStore"
import { openSessionCore } from "../../src/engine/sessionCore"
import type { SipaDepositEvent } from "../../src/engine/deposits/sipaDeposits"
import { OPERATIONS_STORAGE_KEY } from "../../src/storageMigrations/operations"
import { BROADCASTS_STORAGE_KEY } from "../../src/storageMigrations/sipaDeposits"

const PAGE = "obsidion."
const SIPA = "0x00000000000000000000000000000000000000a1" as Address
const ALICE = { name: "alice", address: `0x${"a1".repeat(32)}`, tag: "alice" }
const SEED: SipaDepositEvent = {
  type: "seeded",
  fields: {
    sipaAddress: SIPA,
    recipientL2Address: `0x${"2a".repeat(32)}`,
    messageSecret: "0xsecret",
    recipientHash: "0xhash",
    recoveryAddress: "",
    l1ChainId: 1,
    networkId: "0x00000000000000000000000000000000000000e1",
    amount: "0",
    tokenSymbol: "DAI",
    phase: "broadcast",
    startTime: 1,
    intent: "registration",
  },
}

/** A core over the `acct` namespace of a page database whose entries are `entries`. */
function open(account: boolean, entries = new Map<string, string>()) {
  const page = openDatabase(memoryBackend(entries))
  const legacy = page.scoped(PAGE)
  return openSessionCore({
    db: page.scoped(`${PAGE}acct.`),
    now: () => 5_000,
    sinceLoad: () => 0,
    catchUp: createCatchUp(),
    account,
    legacy: {
      sipaDeposits: { db: legacy, scope: "acct" },
      operations: { db: legacy, scope: "acct" },
    },
  })
}

describe("openSessionCore", () => {
  it("keeps an account's contacts and takes its registration seeds", async () => {
    const core = open(true)
    await core.contacts?.addEntry(ALICE)
    await core.sipaDeposits.apply(SIPA, SEED)
    expect((await core.contacts?.all())?.map((c) => c.tag)).toEqual(["alice"])
    expect(await core.sipaDeposits.get(SIPA)).toMatchObject({ intent: "registration" })
  })

  it("keeps no contacts for a visitor, and refuses its registration seeds", async () => {
    const core = open(false)
    expect(core.contacts).toBeNull()
    await expect(core.sipaDeposits.apply(SIPA, SEED)).rejects.toMatchObject({
      code: "wallet.notReady",
    })
  })

  it("imports an older build's operations and deposit broadcasts from the legacy scopes", async () => {
    const operation = {
      operationId: "mine",
      flow: "send",
      summary: "$25 to @alice",
      state: "local",
      startedAt: 1_000,
      scope: "acct",
    }
    const broadcast = {
      address: SIPA,
      kind: "deposit",
      scope: "acct",
      source: { type: "slot", cacheKey: "k", day: 1, nonce: 1 },
      createdAt: 7,
      state: "queued",
      failures: 0,
    }
    const core = open(
      true,
      new Map([
        [`${PAGE}${OPERATIONS_STORAGE_KEY}`, JSON.stringify({ mine: operation })],
        [`${PAGE}${BROADCASTS_STORAGE_KEY}`, JSON.stringify({ a: broadcast })],
      ]),
    )
    expect((await loadRecords(core.operations.view)).map((r) => r.operationId)).toEqual(["mine"])
    expect((await loadRecords(core.sipaDeposits.view)).map((r) => r.broadcast?.state)).toEqual([
      "queued",
    ])
  })
})
