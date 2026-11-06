// @vitest-environment node
/** The deposit form's L1 balance: returning focus reads it again at once, and the newest read wins. */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  createCatchUp,
  createMilestones,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type Runtime,
} from "@obsidion/front-core"
import { l1Balances, refreshOnFocus } from "../../../src/features/deposit/l1Balances"
import type { L1TokenBalance } from "../../../src/features/deposit/l1DepositTokenBalance"

const ACCOUNT = `0x${"ab".repeat(20)}` as const
const balance = (raw: bigint): L1TokenBalance => ({
  raw,
  value: Number(raw),
  display: `${raw} DAI`,
  symbol: "DAI",
  decimals: 18,
})

let runtime: Runtime
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  runtime.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("reads again when the page regains focus, and an older read never lands over it", async () => {
  const pending: ((balance: L1TokenBalance) => void)[] = []
  const balances = l1Balances({} as never, () => new Promise((resolve) => pending.push(resolve)))
  runtime = startRuntime([balances.task], {
    db: openDatabase(memoryBackend()),
    milestones: createMilestones({ catchUp: createCatchUp() }),
    visible: memoryStore(true).readonly,
    pace: createPace(),
  })
  const focused = memoryStore(true)
  const offFocus = refreshOnFocus(focused.readonly, balances)
  const form = balances.read({ account: ACCOUNT })
  const off = form.subscribe(() => {})
  await flush()
  expect(pending).toHaveLength(1)

  focused.set(false)
  await flush()
  expect(pending).toHaveLength(1)
  focused.set(true)
  await flush()
  expect(pending).toHaveLength(2)

  pending[1]!(balance(5n))
  await flush()
  pending[0]!(balance(1n))
  await flush()
  expect(form.get()?.value).toEqual(balance(5n))
  off()
  offFocus()
})
