import type { PublicClient } from "viem"
import { describe, expect, it } from "vitest"

import { startIndexer } from "./indexer_runner.js"
import { LmdbResolverStore } from "./lmdb_resolver_store.js"
import { METADATA_REGISTRY, indexerDeps, sealedAt } from "./test_helpers.js"

describe("startIndexer", () => {
  it("runs once for each event the Lambda Web Adapter posts, and fails the event when the run fails", async () => {
    const store = await LmdbResolverStore.openEphemeral()
    const { deps } = indexerDeps([sealedAt(1, 5n)], { head: 30n }, store)
    let fail = false
    const flaky = {
      ...deps,
      publicClient: {
        ...deps.publicClient,
        getBlockNumber: () =>
          fail ? Promise.reject(new Error("rpc down")) : deps.publicClient.getBlockNumber(),
      } as unknown as PublicClient,
    }
    const indexer = await startIndexer({ httpHost: "127.0.0.1", httpPort: 0 }, flaky)
    const url = `http://127.0.0.1:${indexer.port}`
    try {
      const health = await fetch(`${url}/health`)
      const run = await fetch(`${url}/events`, { method: "POST", body: "{}" })
      fail = true
      const failed = await fetch(`${url}/events`, { method: "POST", body: "{}" })
      expect([health.status, run.status, failed.status]).toEqual([200, 200, 500])
      expect([await run.json(), await failed.json()]).toEqual([
        {
          registry: METADATA_REGISTRY,
          fromBlock: "0",
          cursor: "18",
          handovers: 1,
          skipped: 0,
          caughtUp: true,
        },
        { message: "rpc down" },
      ])
    } finally {
      await indexer.close()
      await store.close()
    }
  })
})
