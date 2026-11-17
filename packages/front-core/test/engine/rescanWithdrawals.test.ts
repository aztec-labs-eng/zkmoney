// @vitest-environment node
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  ObsidionWallet,
  OxideTokenImmutables,
  PortalDomain,
  ScannedWithdrawEvent,
  WithdrawEventSource,
  WithdrawalExecutor,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { getAddress, parseUnits, type Address } from "viem"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createWithdrawals } from "../../src/engine/withdrawals"
import {
  rescanWithdrawals,
  type RescanDeps,
  type RescanToken,
} from "../../src/engine/withdrawalsSlice"
import { chainDeps } from "../oxide/chainFactsDeps"

const WALLET = {} as ObsidionWallet
const OWNER = "0xowner"
const DEPS = {} as RescanDeps
const MAIN: RescanToken = { tokenService: {} as RescanToken["tokenService"] }
const SAVINGS: RescanToken = { ...MAIN, tuple: { l2Token: "0xsavings" } as RescanToken["tuple"] }
type TokenRescan = NonNullable<Parameters<typeof rescanWithdrawals>[1]>
const record = (id: string) => ({ localId: id } as WithdrawalRecord)

/** A scan that answers from `outcomes` in turn, per token, and counts its calls. */
function scanner(outcomes: Record<string, Array<"ok" | "fail" | "skip">>) {
  const calls: string[] = []
  const scan = vi.fn<TokenRescan>(async (_deps, _wallet, _owner, token, skip) => {
    const key = token.tuple?.l2Token ?? "main"
    calls.push(key)
    await Promise.resolve()
    const outcome = outcomes[key]?.shift() ?? "ok"
    if (outcome === "fail") throw new Error("rpc down")
    if (outcome === "skip") skip()
    return [record(`${key}-${calls.length}`)]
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
    expect(again).toEqual([...first, record("0xsavings-2")])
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

    await expect(rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])).resolves.toHaveLength(1)
    const strict = rescanWithdrawals({ ...DEPS, strict: true }, scan)
    await expect(strict(WALLET, OWNER, [MAIN])).rejects.toMatchObject({ code: "scan.incomplete" })
    await strict(WALLET, OWNER, [MAIN])

    expect(calls).toEqual(["main", "main", "main"])
  })

  it("keeps each session's passes to itself", async () => {
    const { scan, calls } = scanner({})

    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])
    await rescanWithdrawals(DEPS, scan)(WALLET, OWNER, [MAIN])

    expect(calls).toEqual(["main", "main"])
  })
})

const WIRED = {
  portal: `0x${"70".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  l2Token: `0x${"2a".repeat(32)}`,
  plainWithdrawalExecutor: getAddress(`0x${"e8".repeat(20)}`),
} as OxideEnvTuple
// The L1 token a burn's amount counts; its symbol differs from the L2 token's.
const SUSDS = `0x${"5d".repeat(20)}` as Address
const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`)
const TOKEN_SERVICE = {
  fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
  getTokenContract: async () => ({}),
} as unknown as RescanToken["tokenService"]
const NETWORK_WALLET = { networkId: "0xnet" } as ObsidionWallet

const event = (over: Partial<ScannedWithdrawEvent>): ScannedWithdrawEvent => ({
  txHash: `0x${"0b".repeat(32)}`,
  blockNumber: 50,
  withdrawalId: `0x${"3a".repeat(32)}`,
  executor: WIRED.plainWithdrawalExecutor as Address,
  withdrawalFee: 0n,
  l1Recipient: RECIPIENT,
  amount: parseUnits("10", 18),
  proverTip: 0n,
  relayerTip: WITHDRAW_RELAYER_TIP,
  ...over,
})

type Source = Parameters<NonNullable<RescanDeps["events"]>>[0]

/**
 * A Session's rescan deps over `listed`, the burns the account's events name, each at block time
 * 1_234_000. Main's deployment is wired; an executor's terms read through `readExecutor`.
 */
function session(
  listed: (source: Source) => Promise<ScannedWithdrawEvent[]>,
  readExecutor: (address: Address) => Promise<WithdrawalExecutor> = async (address) =>
    ({ address, fee: 0n } as unknown as WithdrawalExecutor),
) {
  const { query } = chainDeps()
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const executor = query<[Address], WithdrawalExecutor>("withdrawalExecutor", {
    load: (address) => readExecutor(address),
  })
  const scans: unknown[] = []
  const deps: RescanDeps = {
    store,
    wake: () => {},
    chain: {
      oxideTuple: query<[], OxideEnvTuple>("oxideTuple", { load: async () => WIRED })(),
      tokenMetadata: query("tokenMetadata", {
        load: async (token: Address) => ({
          symbol: token === SUSDS ? "sUSDS" : "DAI",
          decimals: 18,
        }),
      }),
      tokenImmutablesOf: query("tokenImmutablesOf", {
        load: async () => ({ portal: WIRED.portal } as unknown as OxideTokenImmutables),
      }),
      portalDomain: query("portalDomain", { load: async () => ({} as PortalDomain) }),
      withdrawalExecutorAt: (address: Address) => executor(address),
    },
    events: (source): WithdrawEventSource => {
      scans.push(source)
      const listWithdrawals = () => listed(source)
      return {
        headBlock: async () => 100,
        listWithdrawals,
        scanWithdrawals: async () => ({ withdrawals: await listWithdrawals(), unread: [] }),
        blockTimestampMs: async () => 1_234_000,
      }
    },
  }
  return { store, deps, scans }
}

describe("a token's rescan", () => {
  it("rebuilds the burns its events name, keeping each burn's executor, and skips the ones stored", async () => {
    const retired = getAddress(`0x${"e9".repeat(20)}`)
    const escrow = getAddress(`0x${"e5".repeat(20)}`)
    const known = event({ txHash: `0x${"0a".repeat(32)}`, blockNumber: 42 })
    const { store, deps } = session(async () => [
      known,
      // An executor the bridge no longer lists: the burn's own is what the record keeps.
      event({
        executor: retired,
        withdrawalFee: 7n,
        l1Recipient: escrow,
        amount: parseUnits("60", 18),
      }),
    ])
    await store.ready
    await store.create({
      localId: "known",
      networkId: "0xnet",
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "10",
      tokenSymbol: "DAI",
      phase: "l2_mined",
      l2TxHash: known.txHash as `0x${string}`,
      startTime: 1,
    })

    const rebuilt = await rescanWithdrawals(deps)(NETWORK_WALLET, OWNER, [
      { tokenService: TOKEN_SERVICE },
    ])

    expect(rebuilt).toHaveLength(1)
    // The events name the address the burn pays, so a rebuilt escrow burn shows the escrow.
    expect(rebuilt[0]).toMatchObject({
      tokenSymbol: "DAI",
      l2TxHash: `0x${"0b".repeat(32)}`,
      phase: "l2_mined",
      amount: "60",
      recipient: escrow,
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      startTime: 1_234_000,
      deployment: { portal: WIRED.portal, l2Token: WIRED.l2Token, executor: retired },
      withdrawalFee: "7",
      rebuilt: true,
    })
    expect(await store.all()).toHaveLength(2)
  })

  it("names a Savings burn in its bridge's underlying shares, not the token it pays out", async () => {
    const { deps } = session(async () => [event({ txHash: `0x${"0c".repeat(32)}` })])

    const [record] = await rescanWithdrawals(deps)(NETWORK_WALLET, OWNER, [
      {
        tokenService: TOKEN_SERVICE,
        tuple: { ...WIRED, l2Token: `0x${"5c".repeat(32)}`, underlying: SUSDS },
      },
    ])

    expect(record?.tokenSymbol).toBe("sUSDS")
  })

  it("tells the rescan's caller of each burn its scan sighted", async () => {
    const burn = `0x${"0b".repeat(32)}`
    const { deps } = session(async (source) => {
      source.onSighted?.(burn)
      return []
    })
    const sighted: string[] = []

    await rescanWithdrawals({ ...deps, onSighted: (tx) => void sighted.push(tx) })(
      NETWORK_WALLET,
      OWNER,
      [{ tokenService: TOKEN_SERVICE }],
    )

    expect(sighted).toEqual([burn])
  })

  it("scans a token again when its pass could not read a burn's executor", async () => {
    let reads = 0
    const { deps, scans } = session(
      async (source) => {
        // The real source skips a burn whose executor it cannot read.
        await Promise.allSettled([source.readExecutor(WIRED.plainWithdrawalExecutor as Address)])
        return []
      },
      async (address) => {
        if (reads++ === 0) throw new Error("L1 read timed out")
        return { address, fee: 0n } as unknown as WithdrawalExecutor
      },
    )
    const rescan = rescanWithdrawals(deps)
    const token = { tokenService: TOKEN_SERVICE }

    await rescan(NETWORK_WALLET, OWNER, [token])
    await rescan(NETWORK_WALLET, OWNER, [token])
    await rescan(NETWORK_WALLET, OWNER, [token])

    // The read that failed drops the pass; the next one reads its executor and is kept.
    expect(scans).toHaveLength(2)
  })
})
