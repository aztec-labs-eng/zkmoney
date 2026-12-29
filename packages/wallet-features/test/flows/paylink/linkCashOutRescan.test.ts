// @vitest-environment node
/**
 * The link cash-out rescan as a session task: it rebuilds the link the visitor page asks for once
 * its needs are ready, each link once, and retries a pass that failed.
 */
import { afterEach, expect, it, vi } from "vitest"
import { startRuntime } from "@obsidion/front-core/headless"
import { linkCashOutRescan } from "../../../src/flows/paylink/linkCashOutRescan"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function harness(rebuild: (fragment: string) => Promise<void>) {
  const wallet = later<never>("wallet")
  const contractService = later<never>("contractService")
  const h = sessions((tasks, deps) => startRuntime(tasks, deps))
  ends.push(h.end)
  const rescan = linkCashOutRescan(
    { wallet: wallet.service, contractService: contractService.service },
    (_chain, fragment) => rebuild(fragment),
  )
  h.tasks.push(rescan.task)
  const ready = () => {
    wallet.ready({} as never)
    contractService.ready({} as never)
  }
  return { ...h, rescan, ready }
}

it("rebuilds the wanted link once its needs are ready, and each link once", async () => {
  vi.useFakeTimers()
  const rebuilt: string[] = []
  const h = harness(async (fragment) => void rebuilt.push(fragment))
  h.start()
  h.rescan.want("a")
  await vi.advanceTimersByTimeAsync(60_000)
  expect(rebuilt).toEqual([])
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(rebuilt).toEqual(["a"])

  h.rescan.want("a")
  h.rescan.want("b")
  await vi.advanceTimersByTimeAsync(0)
  h.rescan.want("a")
  await vi.advanceTimersByTimeAsync(0)
  expect(rebuilt).toEqual(["a", "b"])
})

it("retries a pass that failed", async () => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  let down = true
  const rebuilt: string[] = []
  const h = harness(async (fragment) => {
    if (down) throw new Error("node down")
    rebuilt.push(fragment)
  })
  h.start()
  h.ready()
  h.rescan.want("a")
  await vi.advanceTimersByTimeAsync(0)
  expect(rebuilt).toEqual([])
  down = false
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(rebuilt).toEqual(["a"])
})
