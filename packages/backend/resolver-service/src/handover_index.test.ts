import type { Address, PublicClient } from "viem"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { indexHandovers, scheduleHandoverIndex } from "./handover_index.js"
import { LmdbResolverStore } from "./lmdb_resolver_store.js"
import type { ResolverStore } from "./resolver_store.js"
import { ACCOUNT, METADATA_REGISTRY, OPERATOR, indexerDeps, sealedAt } from "./test_helpers.js"

const BOB: Address = "0x00000000000000000000000000000000000000bb"
const OTHER_OPERATOR: Address = "0x00000000000000000000000000000000000000f4"

let store: ResolverStore

beforeEach(async () => {
  store = await LmdbResolverStore.openEphemeral()
})
afterEach(async () => {
  await store.close()
})

const indexed = async (account: Address) =>
  (await store.readHandover(METADATA_REGISTRY, account, OPERATOR)).handover?.handover

describe("indexHandovers", () => {
  it("keeps each account's latest handover up to 12 blocks below the head and resumes from its cursor", async () => {
    const logs = [
      sealedAt(1, 3n),
      sealedAt(2, 7n, { logIndex: 1 }),
      sealedAt(3, 7n, { logIndex: 0 }),
      sealedAt(4, 5n, { user: BOB }),
      sealedAt(5, 9n, { resolverOperator: OTHER_OPERATOR }),
      sealedAt(6, 25n),
    ]
    const chain = { head: 30n }
    const { deps, client } = indexerDeps(logs, chain, store)

    const first = await indexHandovers(deps)
    expect([await indexed(ACCOUNT), await indexed(BOB)]).toEqual([
      logs[1]!.handover,
      logs[3]!.handover,
    ])
    chain.head = 40n
    const second = await indexHandovers(deps)
    expect(await indexed(ACCOUNT)).toBe(logs[5]!.handover)

    expect(client.queries).toEqual([
      { fromBlock: 0n, toBlock: 18n },
      { fromBlock: 19n, toBlock: 28n },
    ])
    expect([first, second]).toEqual([
      {
        registry: METADATA_REGISTRY,
        fromBlock: 0n,
        cursor: 18n,
        handovers: 4,
        skipped: 0,
        caughtUp: true,
      },
      {
        registry: METADATA_REGISTRY,
        fromBlock: 19n,
        cursor: 28n,
        handovers: 1,
        skipped: 0,
        caughtUp: true,
      },
    ])
  })

  it("skips an event whose bytes are not a handover's length, so the account keeps its last handover", async () => {
    const logs = [
      sealedAt(1, 3n),
      { ...sealedAt(2, 5n), handover: "0x02" as const },
      { ...sealedAt(3, 6n), handover: `0x${"03".repeat(1715)}` as const },
    ]
    const { deps } = indexerDeps(logs, { head: 30n }, store)

    expect(await indexHandovers(deps)).toMatchObject({ handovers: 1, skipped: 2 })
    expect(await indexed(ACCOUNT)).toBe(logs[0]!.handover)
  })

  // One week of 12-second slots below the index depth.
  it("starts its first run 50,400 blocks below the index depth", async () => {
    const logs = [sealedAt(1, 49_587n), sealedAt(2, 49_588n, { user: BOB })]
    const { deps, client } = indexerDeps(logs, { head: 100_000n }, store)

    const run = await indexHandovers(deps, { chunkBlocks: 100_000n })
    expect([run.fromBlock, run.cursor, client.queries]).toEqual([
      49_588n,
      99_988n,
      [{ fromBlock: 49_588n, toBlock: 99_988n }],
    ])
    expect([await indexed(ACCOUNT), await indexed(BOB)]).toEqual([undefined, logs[1]!.handover])
  })

  it("reads nothing while the chain is shorter than the index depth", async () => {
    const { deps, client } = indexerDeps([sealedAt(1, 3n)], { head: 11n }, store)

    expect(await indexHandovers(deps)).toMatchObject({ cursor: undefined, caughtUp: true })
    expect(client.queries).toEqual([])
  })

  it("starts no chunk after its time budget, and the next run continues from the cursor", async () => {
    const logs = [sealedAt(1, 15n), sealedAt(2, 25n), sealedAt(3, 35n)]
    const { deps, client } = indexerDeps(logs, { head: 50n }, store)
    let clock = 0
    const timed = {
      ...deps,
      publicClient: {
        ...deps.publicClient,
        getContractEvents: (query: never) => {
          clock += 60
          return client.getContractEvents(query)
        },
      } as unknown as PublicClient,
    }
    const options = { chunkBlocks: 10n, budgetMs: 100, now: () => clock }

    const first = await indexHandovers(timed, options)
    expect([first.cursor, first.caughtUp, await indexed(ACCOUNT)]).toEqual([
      19n,
      false,
      logs[0]!.handover,
    ])
    const second = await indexHandovers(timed, options)
    expect([second.cursor, second.caughtUp, await indexed(ACCOUNT)]).toEqual([
      38n,
      true,
      logs[2]!.handover,
    ])
    expect(client.queries).toEqual([
      { fromBlock: 0n, toBlock: 9n },
      { fromBlock: 10n, toBlock: 19n },
      { fromBlock: 20n, toBlock: 29n },
      { fromBlock: 30n, toBlock: 38n },
    ])
  })

  it("keeps the cursor at the last chunk it wrote when a write fails", async () => {
    const { deps } = indexerDeps([sealedAt(1, 5n), sealedAt(2, 15n)], { head: 50n }, store)
    let writes = 0
    const failing = {
      ...deps,
      store: {
        readHandoverCursor: store.readHandoverCursor.bind(store),
        writeHandovers: (...args: Parameters<ResolverStore["writeHandovers"]>) =>
          ++writes === 2 ? Promise.reject(new Error("store down")) : store.writeHandovers(...args),
      } as unknown as ResolverStore,
    }

    await expect(indexHandovers(failing, { chunkBlocks: 10n })).rejects.toThrow("store down")
    expect(await store.readHandoverCursor(METADATA_REGISTRY, OPERATOR)).toBe(9n)
    expect(await indexed(ACCOUNT)).toBe(sealedAt(1, 5n).handover)
  })
})

describe("scheduleHandoverIndex", () => {
  it("runs the indexer in process until stopped", async () => {
    const chain = { head: 30n }
    const { deps, client } = indexerDeps([sealedAt(1, 5n), sealedAt(2, 40n)], chain, store)

    const timer = scheduleHandoverIndex(deps, 1)
    await expect.poll(() => client.queries.length).toBe(1)
    await timer.stop()
    chain.head = 100n
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect([await indexed(ACCOUNT), client.queries.length]).toEqual([sealedAt(1, 5n).handover, 1])
  })
})
