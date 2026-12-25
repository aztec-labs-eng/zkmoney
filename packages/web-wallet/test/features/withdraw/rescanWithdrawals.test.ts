import { withdrawalRecord, type WithdrawalBurnFields } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  rescanWithdrawals,
  type RescanDeps,
  type RescanToken,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"

const WALLET = {} as ObsidionWallet
const OWNER = "0xowner"
const DEPS = {} as RescanDeps
const MAIN: RescanToken = { tokenService: {} as RescanToken["tokenService"] }
const SAVINGS: RescanToken = { ...MAIN, tuple: { l2Token: "0xsavings" } as RescanToken["tuple"] }
type TokenRescan = NonNullable<Parameters<typeof rescanWithdrawals>[1]>
const record = (id: string) => withdrawalRecord({ localId: id } as WithdrawalBurnFields)

/** A scan that answers from `outcomes` in turn, per token, and counts its calls. */
function scanner(outcomes: Record<string, Array<"ok" | "fail" | "skip" | "short">>) {
  const calls: string[] = []
  const scan = vi.fn<TokenRescan>(async (_deps, _wallet, _owner, token, skip) => {
    const key = token.tuple?.l2Token ?? "main"
    calls.push(key)
    await Promise.resolve()
    const outcome = outcomes[key]?.shift() ?? "ok"
    if (outcome === "fail") throw new Error("rpc down")
    if (outcome === "skip") skip()
    const records = [record(`${key}-${calls.length}`)]
    return { records, complete: outcome !== "skip" && outcome !== "short" }
  })
  return { scan, calls }
}

describe("rescanWithdrawals", () => {
  it("scans each token once per session, and a token a later call names then", async () => {
    const { scan, calls } = scanner({})
    const rescan = rescanWithdrawals(DEPS, scan)

    const first = await rescan(WALLET, OWNER, [MAIN])
    const again = await rescan(WALLET, OWNER, [MAIN, SAVINGS])

    expect(calls).toEqual(["main", "0xsavings"])
    expect(again).toEqual({
      records: [...first.records, record("0xsavings-2")],
      complete: true,
    })
  })

  it.each([
    ["failed", { main: ["fail" as const] }, MAIN],
    ["ran without every executor", {}, { ...MAIN, partial: true }],
  ])("scans a token again after its pass %s", async (_, outcomes, first) => {
    const { scan, calls } = scanner(outcomes)
    const rescan = rescanWithdrawals(DEPS, scan)

    // The first pass may fail or resolve; either way it leaves no pass behind.
    await Promise.allSettled([rescan(WALLET, OWNER, [first])])
    await rescan(WALLET, OWNER, [MAIN])
    await rescan(WALLET, OWNER, [MAIN])

    expect(calls).toEqual(["main", "main"])
  })

  it("resolves a pass that skipped a burn, and rejects it when strict; either scans again", async () => {
    const { scan, calls } = scanner({ main: ["skip", "skip"] })

    await expect(rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])).resolves.toMatchObject({
      records: [record("main-1")],
      complete: false,
    })
    const strict = rescanWithdrawals({ ...DEPS, strict: true }, scan)
    await expect(strict(WALLET, OWNER, [MAIN])).rejects.toMatchObject({ code: "scan.incomplete" })
    await strict(WALLET, OWNER, [MAIN])

    expect(calls).toEqual(["main", "main", "main"])
  })

  it("scans every token past one that left a burn unread, and only that one again", async () => {
    const { scan, calls } = scanner({ main: ["short"] })
    const rescan = rescanWithdrawals(DEPS, scan)

    expect(await rescan(WALLET, OWNER, [MAIN, SAVINGS])).toMatchObject({ complete: false })
    expect(await rescan(WALLET, OWNER, [MAIN, SAVINGS])).toMatchObject({ complete: true })

    expect(calls).toEqual(["main", "0xsavings", "main"])
  })

  it("keeps each session's passes to itself", async () => {
    const { scan, calls } = scanner({})

    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])
    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])

    expect(calls).toEqual(["main", "main"])
  })
})
