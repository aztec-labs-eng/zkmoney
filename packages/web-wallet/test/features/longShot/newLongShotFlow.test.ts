import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type LongShotGameRecord,
  type LongShotGames,
  type RecordSet,
} from "@obsidion/front-core"
import {
  decodeLinkFragment,
  encodeLinkFragment,
  encodeLongShotInline,
  LinkKind,
  type LongShotClient,
  type LongShotGameParams,
} from "@obsidion/sdk"
import {
  sessionLongShot,
  type OpenedLongShotGame,
  type SessionLongShot,
  type SessionLongShotDeps,
} from "../../../src/features/longShot/longShotReads"
import { openNewLongShotFlow } from "../../../src/features/longShot/NewLongShotScreen/newLongShotFlow"
import { openTreasuryFlow } from "../../../src/features/longShot/LongShotTreasury/treasuryFlow"
import { operationRecord, testSession } from "../../support/operations"

/** These tests build no client: a read would fail them. */
const noReads = () => Promise.reject(new WalletError("invariant", "no reads in this test"))

/** A session Long shot over the test page's queries, with nothing to read or sign unless a test gives it. */
const longShotOver = (deps: Partial<SessionLongShotDeps>) =>
  sessionLongShot({
    query: testSession().page.query,
    read: noReads,
    signer: null,
    games: null,
    now: () => 0,
    seconds: memoryStore(0).readonly,
    operator: null,
    ...deps,
  })

const TOKEN = {
  address: "0x01",
  name: "Dai",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  price: 1,
  amount: 0,
}
/** The test operator: the test session's operations, proving at once, filing rows on the test network. */
const operatorOf = () => ({
  operations: testSession().operations,
  prover: { runBackground: <T>(start: () => Promise<T>) => start() },
  rowBase: async () => ({ networkId: "test", token: TOKEN }),
})
/** An operation handle that keeps the rows it is given. */
const handle = (operationId: string, rows: unknown[] = []) => ({
  operationId,
  sent: async () => {},
  transfer: async (row: unknown) => {
    rows.push(row)
  },
})

const GAME: LongShotGameParams = { seed: 1_000n, minStake: 1n, feeBps: 500n, treasury: 100_000n }
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)

function flowOpening(open: SessionLongShot["open"]) {
  const session = testSession()
  return openNewLongShotFlow({
    operations: session.operations,
    page: session.page,
    longShot: { ...session.longShot, open },
  })
}

const opened = async (): Promise<OpenedLongShotGame> => ({
  link: { secret: new Fr(1n), classId: new Fr(2n), chainId: 1, rollupVersion: 1, seed: SEED },
  game: AztecAddress.fromNumberUnsafe(7),
  shortFragment: encodeLinkFragment(LinkKind.LongShot, SEED),
  txHash: `0x${"ab".repeat(32)}`,
})

describe("openNewLongShotFlow", () => {
  it("opens the confirmed terms and keeps the game's short link", async () => {
    const asked: LongShotGameParams[] = []
    const flow = flowOpening((game) => {
      asked.push(game)
      return opened()
    })
    flow.confirm(GAME)
    await flow.open()
    expect(asked).toEqual([GAME])
    const url = flow.state.get().opened
    expect(url).toBeDefined()
    const short = decodeLinkFragment(url!.slice(url!.indexOf("#") + 1))
    expect(short).toMatchObject({ kind: LinkKind.LongShot, seed: SEED })
    expect(flow.state.get().confirming).toBeUndefined()
  })

  it("keeps the confirm sheet with the failure's code when the open fails", async () => {
    const flow = flowOpening(() => Promise.reject(new WalletError("longShot.invalidTerms")))
    flow.confirm(GAME)
    await flow.open()
    expect(flow.state.get()).toMatchObject({
      confirming: GAME,
      opening: false,
      error: "longShot.invalidTerms",
    })
    expect(flow.state.get().opened).toBeUndefined()
  })

  it("does not open twice while an open runs, and lists the open as an operation", async () => {
    let calls = 0
    const flow = flowOpening(() => {
      calls++
      return opened()
    })
    flow.confirm(GAME)
    await Promise.all([flow.open(), flow.open()])
    expect(calls).toBe(1)
    const record = testSession()
      .operations.view.get()
      .records.find((r) => r.flow === "longshot-open")
    expect(operationRecord(record?.operationId)).toBeDefined()
  })
})

describe("sessionLongShot.open", () => {
  it("saves the game's record under its operation before the send, and files its row", async () => {
    const saved: LongShotGameRecord[] = []
    const games: LongShotGames = {
      ready: Promise.resolve(),
      view: memoryStore<RecordSet<LongShotGameRecord>>({
        records: [],
        loaded: true,
        failed: false,
      }).readonly,
      put: async (record) => {
        saved.push(record)
      },
    }
    let savedAtSend: number | undefined
    const rows: unknown[] = []
    const longShot = longShotOver({
      games,
      operator: operatorOf(),
      now: () => 1_000,
      fakes: {
        async longShotOpen(_game, save) {
          const created = await opened()
          await save(created)
          savedAtSend = saved.length
          return created
        },
      },
    })
    const created = await longShot.open(GAME, handle("op-1", rows))
    expect(saved).toEqual([
      expect.objectContaining({
        game: created.game.toString().toLowerCase(),
        operationId: "op-1",
        createdAt: 1_000,
      }),
    ])
    expect(savedAtSend).toBe(1)
    expect(rows).toEqual([
      {
        kind: "longshot-open",
        payload: expect.objectContaining({
          game: encodeLongShotInline(created.link),
          amountAtomic: String(GAME.treasury),
        }),
      },
    ])
  })

  it("refuses a visitor, who has no account to play from", async () => {
    await expect(longShotOver({}).open(GAME, handle("op-2"))).rejects.toMatchObject({
      code: "wallet.notReady",
    })
  })
})

describe("openTreasuryFlow", () => {
  const TX = `0x${"ef".repeat(32)}`
  function flowWithdrawing(withdrawTreasury: LongShotClient["withdrawTreasury"]) {
    const session = testSession()
    const client = { withdrawTreasury } as LongShotClient
    const read = session.longShot.snapshot("fragment")
    // The flow reads the game again after a withdrawal; these tests read no chain.
    const snapshot: SessionLongShot["snapshot"] = () => ({ ...read, refresh: () => undefined })
    return openTreasuryFlow(
      {
        operations: session.operations,
        page: session.page,
        longShot: { ...session.longShot, client: async () => client, snapshot },
      },
      "fragment",
    )
  }

  it("withdraws the amount as an operation, and closes the sheet", async () => {
    let operationId: string | undefined
    const flow = flowWithdrawing(async (_amount, options) => {
      operationId = options?.operationId
      await options?.onTxHash?.(TX, { expiresAtMs: 0 })
      return TX
    })
    flow.openSheet()
    await flow.withdraw(500n)
    expect(flow.state.get()).toEqual({ sheet: false, withdrawing: false })
    expect(operationRecord(operationId)).toMatchObject({ flow: "longshot-withdraw", txHash: TX })
  })

  it("keeps the sheet with the refusal's code", async () => {
    const flow = flowWithdrawing(() => Promise.reject(new WalletError("longShot.overTreasury")))
    flow.openSheet()
    await flow.withdraw(5_000n)
    expect(flow.state.get()).toEqual({
      sheet: true,
      withdrawing: false,
      error: "longShot.overTreasury",
    })
  })
})
