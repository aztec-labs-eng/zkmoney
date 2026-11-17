/**
 * The account's Savings in the engine's state: front-core's Savings line, with its dollar figures
 * as text, from the moment the deployment's holdings and the account's shares are read, following
 * the shares the balance stores.
 */
import type { SkyEscrowHolding, OxideBridge } from "@obsidion/core/oxide"
import {
  balanceScope,
  createBalanceStore,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  RATE_SCALE,
  savingsLine,
  selectSavingsLine,
  type BalanceEntry,
  type ChainReads,
  type RecordSet,
  type SavingsPrice,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { accountSavings, openSavings } from "../src/app/savings"
import type { EngineSavings } from "../src/protocol"
import { account, holding, running, SIGN_IN } from "./harness"

const WAD = 10n ** 18n
const COMPLETE_ADDRESS = `0x${"2b".repeat(32)}`
const SCOPE = balanceScope("sandbox", COMPLETE_ADDRESS)
const NONE = { records: [], loaded: true, failed: false }
const bridge = (byte: string) => ({ portal: `0x${byte.repeat(20)}` } as OxideBridge)
const sky = (id: string, byte: string): SkyEscrowHolding => ({
  id,
  kind: "yield",
  rail: "skyEscrow",
  l2Token: `0x${byte.repeat(32)}`,
  base: bridge("d1"),
  held: bridge(byte),
  terms: "erc4626",
  conversion: "DaiUsds",
  escrow: { factory: `0x${"fa".repeat(20)}`, withdrawalExecutor: `0x${"e5".repeat(20)}` },
})
const LISTED = sky("fea-sky-new", "b1")
const UNLISTED = sky("fea-sky-old", "b2")
const DEPLOYMENT = {
  status: "ready",
  value: { holdings: [LISTED, UNLISTED], rejected: [] },
  refreshing: false,
} as const
const price = (of: SkyEscrowHolding, sharePrice: bigint, rate?: bigint): SavingsPrice => ({
  sharePrice,
  shareDecimals: 18,
  shareSymbol: "sUSDS",
  assetDecimals: 18,
  assetSymbol: "USDS",
  ...(rate !== undefined && { rate }),
  readAt: 7,
  holding: of,
})
/** The balance's reads of each holding's shares, zero where `shares` names none. */
const held = (shares: Partial<Record<string, bigint>> = {}): RecordSet<BalanceEntry> => ({
  records: [LISTED, UNLISTED].map((of) => ({
    scope: SCOPE,
    token: of.l2Token,
    atomic: shares[of.id] ?? 0n,
    readAt: 1,
  })),
  loaded: true,
  failed: false,
})
/** The Savings the app reads, over front-core's line. */
const savings = (
  listed: string[],
  shares: RecordSet<BalanceEntry>,
  prices: SavingsPrice[],
  deployment: Parameters<typeof selectSavingsLine>[1] = DEPLOYMENT,
) =>
  accountSavings(
    listed.length > 0,
    selectSavingsLine(
      listed,
      deployment,
      { status: "ready", value: prices, refreshing: false },
      shares,
      SCOPE,
      [],
      [],
    ),
  )

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

describe("the account's Savings", () => {
  it("is absent until the deployment's holdings are read", () => {
    expect(savings([LISTED.id], held(), [], { status: "pending" })).toBeUndefined()
  })

  it("is absent while the first read of the deployment's holdings has failed", () => {
    const failed = { status: "failed", error: new Error("L1 is down") } as const
    expect(savings([LISTED.id], held(), [], failed)).toBeUndefined()
  })

  it("follows the shares the balance stores", async () => {
    const balances = createBalanceStore({ db: openDatabase(memoryBackend()), now: () => 1 })
    const chain = {
      holdings: memoryStore(DEPLOYMENT).readonly,
      savingsPrices: memoryStore({
        status: "ready",
        value: [price(LISTED, 2n * WAD)],
        refreshing: false,
      }).readonly,
    } as unknown as Pick<ChainReads, "holdings" | "savingsPrices">
    const owner = { getCompleteAddress: () => ({ toString: () => COMPLETE_ADDRESS }) }
    const session = {
      page: { config: { holdings: [LISTED.id], network: "sandbox" }, chain },
      moves: { view: memoryStore(NONE).readonly },
      withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
    }
    const state = openSavings(
      session.page,
      savingsLine(session, fixed("account", owner as unknown as ObsidionAccount), balances),
    )
    stops.push(state.subscribe(() => {}))
    const valued = () => state.get()?.lines.map(({ shares, valueAtomic }) => [shares, valueAtomic])
    expect(state.get()).toBeUndefined()

    await balances.write(SCOPE, UNLISTED.l2Token, 0n, 1)
    await balances.write(SCOPE, LISTED.l2Token, 5n * WAD, 1)
    await vi.waitFor(() => expect(valued()).toEqual([[`${5n * WAD}`, `${10n * WAD}`]]))
    await balances.write(SCOPE, LISTED.l2Token, 7n * WAD, 2)
    await vi.waitFor(() => expect(valued()).toEqual([[`${7n * WAD}`, `${14n * WAD}`]]))
  })

  it("values each line's shares in dollars at its own price, and totals them", () => {
    const fourPercent = (4n * RATE_SCALE) / 100n
    expect(
      savings([LISTED.id], held({ [LISTED.id]: 5n * WAD }), [price(LISTED, 2n * WAD, fourPercent)]),
    ).toEqual({
      available: true,
      hydrated: true,
      decimals: 18,
      lines: [
        {
          id: LISTED.id,
          symbol: "USDS",
          shares: (5n * WAD).toString(),
          shareDecimals: 18,
          valueAtomic: (10n * WAD).toString(),
          rate: 0.04,
          priceReadAt: 7,
        },
      ],
      totalAtomic: (10n * WAD).toString(),
    })
  })

  it("is offered while the account holds shares of a holding the profile does not list", () => {
    const unlisted = savings([], held({ [UNLISTED.id]: WAD }), [price(UNLISTED, WAD)])
    expect(unlisted).toMatchObject({ available: true, lines: [{ id: UNLISTED.id }] })
  })

  it("leaves the total out while a line with shares has no price", () => {
    const unpriced = savings([LISTED.id], held({ [LISTED.id]: WAD }), [])
    expect(unpriced?.lines).toEqual([{ id: LISTED.id, shares: WAD.toString() }])
    expect(unpriced).not.toHaveProperty("totalAtomic")
  })
})

describe("the engine's state", () => {
  it("carries the signed-in account's Savings", async () => {
    const lines: EngineSavings = { available: true, hydrated: false, decimals: 18, lines: [] }
    const page = running(holding(account({ savings: memoryStore(lines).readonly })))
    stops.push(page.stop, () => page.engine.close())
    await page.request("signIn", SIGN_IN)

    expect(page.states.at(-1)?.account?.savings).toEqual(lines)
  })
})
