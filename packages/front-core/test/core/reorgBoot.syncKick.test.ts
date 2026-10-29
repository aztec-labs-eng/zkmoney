import { memoryBackend } from "../../src/engine/memoryBackend"
import { openDatabase } from "../../src/engine/database"
/** The monitor's PXE sync waits for the first balance, whose read would see its anchor move. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AccountStorage } from "../../src/core/storages/AccountStorage"
import { NetworkStorage } from "../../src/core/storages/NetworkStorage"
import { SIPADepositStore } from "../../src/core/services/deposits/SIPADepositStore"
import { seededActivity } from "../utils/activityFixture"
import { createWithdrawals } from "../../src/engine/withdrawals"
import { createCatchUp } from "../../src/engine/catchUp"
import { createMilestones } from "../../src/engine/milestones"
import { createReorgMonitor, type CreateReorgMonitorOptions } from "../../src/core/reorgBoot"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

vi.mock("@aztec-labs/aztec.js/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec-labs/aztec.js/node")>()
  return { ...actual, createAztecNodeClient: vi.fn() }
})

const emptyActivity = () => seededActivity()

function setup() {
  resetSingleton(AccountStorage as unknown as { instance: AccountStorage | null })
  resetSingleton(NetworkStorage as unknown as { instance: NetworkStorage | null })
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
  const storage = new InMemoryStorageAdapter()
  AccountStorage.get(storage)
  const sync = vi.fn(async () => {})
  const wallet = {
    node: { getNodeInfo: vi.fn(), getTxReceipt: vi.fn() },
    pxe: { sync },
  } as unknown as CreateReorgMonitorOptions["wallet"]
  const milestones = createMilestones({ catchUp: createCatchUp() })
  return {
    milestones,
    monitor: createReorgMonitor({
      wallet,
      storage,
      activity: emptyActivity(),
      withdrawals: createWithdrawals({
        db: openDatabase(memoryBackend()),
        networkId: () => undefined,
      }),
      milestones,
      onOutcome: () => {},
    }),
    sync,
  }
}

describe("createReorgMonitor PXE sync", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it("skips the sync until the first balance is in", async () => {
    const { monitor, sync, milestones } = setup()

    await monitor.runPass({ sideEffects: true })
    expect(sync).not.toHaveBeenCalled()

    milestones.mark("firstBalance")
    await monitor.runPass({ sideEffects: true })
    expect(sync).toHaveBeenCalledTimes(1)
  })
})
