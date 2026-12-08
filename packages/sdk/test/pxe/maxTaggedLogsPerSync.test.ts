/**
 * The PXE patch's `maxTaggedLogsPerSync` (internal-docs/conventions/dependency-patches.md) against the patched
 * `ContractSyncService`: a scope's sync hands each `sync_state` run at most that many of its tagged logs,
 * and runs `sync_state` again until every log is handed out. The fake executor stands in for
 * `sync_state`, which asks for its logs once a run, and yields as an ACVM run does. A failure here means
 * the patch no longer applies.
 */
import { createLogger } from "@aztec-labs/foundation/log"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { BlockHeader } from "@aztec-labs/stdlib/tx"
import { ContractSyncService } from "@aztec-labs/pxe/server"
import { setTimeout as sleep } from "node:timers/promises"
import { describe, expect, it } from "vitest"

type Service = ConstructorParameters<typeof ContractSyncService>
const CHANGE_SET = "change-set"
const LOGS = [0, 1, 2, 3, 4]

const serviceWith = (maxTaggedLogsPerSync: number | undefined) =>
  new ContractSyncService(
    {} as AztecNode,
    { getFunctionCall: async () => ({ name: "sync_state" }) } as unknown as Service[1],
    { getCurrentClassId: async () => Fr.random() } as unknown as Service[2],
    { getNotes: async () => [] } as unknown as Service[3],
    createLogger("test:max-tagged-logs-per-sync"),
    { concurrentContractSyncEnabled: false, maxTaggedLogsPerSync },
  )

/** Syncs one contract for `scopeCount` scopes at once; each scope has `LOGS` and records what each run got. */
const syncWith = async (
  maxTaggedLogsPerSync: number | undefined,
  { scopeCount = 1, takesOnRun = () => true } = {},
) => {
  const service = serviceWith(maxTaggedLogsPerSync)
  const contract = await AztecAddress.random()
  const scopes = await Promise.all(Array.from({ length: scopeCount }, () => AztecAddress.random()))
  const runs = new Map(scopes.map((scope) => [scope.toString(), [] as number[][]]))
  let fetches = 0
  const request = () =>
    service.ensureContractSynced({
      contract,
      functionToInvokeAfterSync: null,
      utilityExecutor: async (_call, [scope]) => {
        if (!takesOnRun()) return
        const page = await service.takeTaggedLogs(CHANGE_SET, contract, scope!, async () => {
          fetches++
          await sleep(1)
          return LOGS
        })
        await sleep(1)
        runs.get(scope!.toString())!.push(page)
      },
      anchorBlockHeader: BlockHeader.empty(),
      changeSetId: CHANGE_SET,
      scopes,
      triggeredBy: undefined,
    })
  const sync = request()
  return {
    service,
    contract,
    scopes,
    sync,
    request,
    runs: [...runs.values()],
    fetches: () => fetches,
  }
}

describe("maxTaggedLogsPerSync", () => {
  it.each([
    { limit: undefined, runs: [[0, 1, 2, 3, 4]] },
    { limit: 5, runs: [[0, 1, 2, 3, 4]] },
    { limit: 2, runs: [[0, 1], [2, 3], [4]] },
  ])(
    "hands every log of each scope to sync_state runs, $limit at a time",
    async ({ limit, runs }) => {
      const sync = await syncWith(limit, { scopeCount: 3 })
      await sync.sync
      expect(sync.runs).toEqual([runs, runs, runs])
      expect(sync.fetches()).toBe(3)
      await expect(sync.service.settle(CHANGE_SET)).resolves.toBeUndefined()
    },
  )

  it("fails the sync and its commit when a run takes none of the held logs", async () => {
    let run = 0
    const sync = await syncWith(2, { takesOnRun: () => ++run === 1 })
    await expect(sync.sync).rejects.toThrow("took none of its 3 held tagged logs")
    await expect(sync.service.settle(CHANGE_SET)).rejects.toThrow("held back")
    sync.service.onOperationEnd(CHANGE_SET, "discarded")
    await expect(sync.service.settle(CHANGE_SET)).resolves.toBeUndefined()
  })

  it("starts a second sync of the same scope once the first one ends, from a fresh fetch", async () => {
    const sync = await syncWith(2)
    sync.service.invalidateContractForScopes(sync.contract, sync.scopes)
    await Promise.all([sync.sync, sync.request()])
    expect(sync.runs).toEqual([[[0, 1], [2, 3], [4], [0, 1], [2, 3], [4]]])
    expect(sync.fetches()).toBe(2)
  })

  it("gives every log to a caller outside a scope's sync", async () => {
    const service = serviceWith(2)
    const [contract, scope] = await Promise.all([AztecAddress.random(), AztecAddress.random()])
    await expect(
      service.takeTaggedLogs(CHANGE_SET, contract, scope, async () => LOGS),
    ).resolves.toEqual(LOGS)
    await expect(service.settle(CHANGE_SET)).resolves.toBeUndefined()
  })
})
