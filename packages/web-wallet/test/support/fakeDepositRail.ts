import { vi } from "vitest"
import type { Address } from "viem"
import { liveStore, memoryStore, type Task } from "@obsidion/front-core"
import { openTestSession } from "./session"
import { patchSipaDeposit, seedSipaDeposit, testSipaDeposits } from "./sipaDeposits"

const CHECK_MS = 4_000

export function provideFakeDepositRail(opts: {
  addresses: () => readonly (string | undefined)[]
  held: (address: Address) => bigint | Promise<bigint>
  token?: (address: Address) => Address | undefined
}) {
  const open = openTestSession()
  const observedAt = memoryStore<number | undefined>(undefined)
  const check = vi.fn(async () => {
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
          amountAtomic: "0",
          startTime: Date.now(),
          ...seen,
        } as never)
    }
    observedAt.set(Date.now())
  })
  const task = { name: "sipaCheck" } as unknown as Task
  const wake = open.wake
  const define = (name: string, value: unknown) =>
    Object.defineProperty(open, name, { configurable: true, value })
  define("tasks", { ...open.tasks, sipaCheck: task })
  define("wake", (target: Task) => (target === task ? check() : wake(target)))
  define("sipaPipeline", {
    passedAt: observedAt.readonly,
    observedAt: liveStore(observedAt.get(), {
      whileSubscribed(set) {
        const off = observedAt.subscribe(() => set(observedAt.get()))
        void check()
        const timer = setInterval(() => void check(), CHECK_MS)
        return () => {
          off()
          clearInterval(timer)
        }
      },
    }),
  })
  return check
}
