/**
 * The PXE patch's `maxTaggedLogsPerSync` (docs/conventions/dependency-patches.md) against the patched
 * `ContractSyncService`: a scope's sync hands each `sync_state` run at most that many of its tagged logs,
 * and runs `sync_state` again until every log is handed out. The fake executor stands in for
 * `sync_state`, which asks for its logs once a run. A failure here means the patch no longer applies.
 */
import { createLogger } from "@aztec-labs/foundation/log"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { BlockHeader } from "@aztec-labs/stdlib/tx"
import { ContractSyncService } from "@aztec-labs/pxe/server"
import { describe, expect, it } from "vitest"

type Service = ConstructorParameters<typeof ContractSyncService>
const CHANGE_SET = "change-set"
const LOGS = [0, 1, 2, 3, 4]

const syncWith = async (maxTaggedLogsPerSync: number | undefined, takesOnRun = () => true) => {
  const contract = await AztecAddress.random()
  const scope = await AztecAddress.random()
  const contractStore = {
    getFunctionCall: async () => ({ name: "sync_state" }),
  } as unknown as Service[1]
  const classService = { getCurrentClassId: async () => Fr.random() } as unknown as Service[2]
  const noteStore = { getNotes: async () => [] } as unknown as Service[3]
  const service = new ContractSyncService(
    {} as AztecNode,
    contractStore,
    classService,
    noteStore,
    createLogger("test:max-tagged-logs-per-sync"),
    { concurrentContractSyncEnabled: false, maxTaggedLogsPerSync },
  )
  let fetches = 0
  const runs: number[][] = []
  const sync = service.ensureContractSynced({
    contract,
    functionToInvokeAfterSync: null,
    utilityExecutor: async () => {
      if (!takesOnRun()) return
      runs.push(
        await service.takeTaggedLogs(CHANGE_SET, contract, scope, async () => {
          fetches++
          return LOGS
        }),
      )
    },
    anchorBlockHeader: BlockHeader.empty(),
    changeSetId: CHANGE_SET,
    scopes: [scope],
    triggeredBy: undefined,
  })
  return { service, sync, runs, fetches: () => fetches }
}

describe("maxTaggedLogsPerSync", () => {
  it.each([
    { limit: undefined, runs: [[0, 1, 2, 3, 4]] },
    { limit: 5, runs: [[0, 1, 2, 3, 4]] },
    { limit: 2, runs: [[0, 1], [2, 3], [4]] },
  ])("hands every log to a sync_state run, $limit at a time", async ({ limit, runs }) => {
    const sync = await syncWith(limit)
    await sync.sync
    expect(sync.runs).toEqual(runs)
    expect(sync.fetches()).toBe(1)
    await expect(sync.service.settle(CHANGE_SET)).resolves.toBeUndefined()
  })

  it("fails the sync and its commit when a run takes none of the held logs", async () => {
    let run = 0
    const sync = await syncWith(2, () => ++run === 1)
    await expect(sync.sync).rejects.toThrow("took none of its 3 held tagged logs")
    await expect(sync.service.settle(CHANGE_SET)).rejects.toThrow("held back")
  })
})
