import { describe, expect, it, vi } from "vitest"
import {
  createRotationMarks,
  memoryBackend,
  memoryStore,
  openDatabase,
  service,
  startRuntime,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { AccountHistory, CheckStatus } from "../../../src/flows/backupPasskey/accountHistory"
import { leftBehindCheck } from "../../../src/flows/backupPasskey/leftBehindCheck"
import { sessions } from "../../../../front-core/test/engine/taskTable"

const EARLIER = `0x${"aa".repeat(32)}`
const ADDRESS = `0x${"bb".repeat(32)}`
const at = (status: CheckStatus): AccountHistory => ({ kind: "rotation", earlier: EARLIER, status })

async function started() {
  const db = openDatabase(memoryBackend())
  const rotationMarks = createRotationMarks({ db })
  await rotationMarks.ready
  await db.write((w) => rotationMarks.moved(EARLIER, ADDRESS, w, "afterAll"))
  const history = memoryStore<AccountHistory>(at({ kind: "unchecked" }))
  const identity = memoryStore({
    value: { address: ADDRESS, claimedAt: 1 } as WalletIdentity,
  })
  const check = vi.fn(async () => undefined)
  const wallet = service(
    "wallet",
    { from: [], retry: "manual" },
    async () => ({} as ObsidionWallet),
  )
  const runtime = sessions(startRuntime)
  runtime.tasks.push(
    leftBehindCheck({
      wallet,
      identity: identity.readonly as never,
      rotationMarks,
      history: history.readonly,
      check,
    }),
  )
  runtime.start()
  const left = () => rotationMarks.view.get().records[0]?.left
  return { runtime, history, check, left }
}

describe("leftBehindCheck", () => {
  it("checks the earlier address once, and drops Home's line once a check finds it empty", async () => {
    const { runtime, history, check, left } = await started()
    await expect.poll(() => check.mock.calls.length).toBe(1)

    history.set(at({ kind: "checking" }))
    history.set(at({ kind: "unchecked" }))
    history.set(at({ kind: "found", held: [] }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(check).toHaveBeenCalledTimes(1)
    expect(left()).toBe("afterAll")

    history.set(at({ kind: "empty" }))
    await expect.poll(left).toBeUndefined()
    runtime.end()
  })

  it("drops the line once a move from the earlier address left nothing", async () => {
    const { runtime, history, left } = await started()
    history.set(at({ kind: "moved" }))
    await expect.poll(left).toBeUndefined()
    runtime.end()
  })
})
