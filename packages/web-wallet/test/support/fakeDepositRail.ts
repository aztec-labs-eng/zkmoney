import { vi } from "vitest"
import type { Address } from "viem"
import { memoryStore, type Task } from "@obsidion/front-core"
import { session } from "../../src/platform/session"
import { patchSipaDeposit, seedSipaDeposit, testSipaDeposits } from "./sipaDeposits"

/** The observe task's pace while a screen watches an address. */
const WATCH_MS = 4_000

/**
 * Stands in for the session's observe task: each pass writes what `held` answers, in fee-token
 * units, onto the record of each address `addresses` names. A pass that sees nothing new writes
 * nothing, as the task's does. A watch runs a pass at once, then on the watch pace. Call it once the
 * test session is open.
 */
export function provideFakeDepositRail(opts: {
  addresses: () => readonly (string | undefined)[]
  held: (address: Address) => bigint | Promise<bigint>
  token?: (address: Address) => Address | undefined
}) {
  const open = session()
  const observedAt = memoryStore<number | undefined>(undefined)
  const observe = vi.fn(async () => {
    for (const address of opts.addresses()) {
      if (!address) continue
      const balance = await opts.held(address as Address)
      const stored = await testSipaDeposits().get(address)
      if (stored?.observedFrom && stored.heldBalance === balance.toString()) continue
      const token = opts.token?.(address as Address)
      const seen = {
        observedFrom: "1",
        heldBalance: balance.toString(),
        ...(balance > 0n && token ? { tokenAddress: token } : {}),
      }
      if (stored) await patchSipaDeposit(address, seen)
      else
        await seedSipaDeposit({
          sipaAddress: address as Address,
          phase: "resolved",
          networkId: "0xnet",
          amount: "0",
          startTime: Date.now(),
          ...seen,
        } as never)
    }
    observedAt.set(Date.now())
  })
  const task = { name: "sipaObserve" } as unknown as Task
  const wake = open.wake
  const define = (name: string, value: unknown) =>
    Object.defineProperty(open, name, { configurable: true, value })
  define("tasks", { ...open.tasks, sipaObserve: task })
  define("wake", (target: Task) => (target === task ? observe() : wake(target)))
  define("sipaPipeline", {
    observedAt: observedAt.readonly,
    watch(wakeObserve: () => void) {
      wakeObserve()
      const timer = setInterval(wakeObserve, WATCH_MS)
      return () => clearInterval(timer)
    },
  })
  return observe
}
