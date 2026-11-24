import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type DoublerGameRecord,
  type DoublerGames,
  type RecordSet,
} from "@obsidion/front-core"
import {
  decodeLinkFragment,
  encodeDoublerInline,
  encodeLinkFragment,
  LinkKind,
  type DoublerGameParams,
} from "@obsidion/sdk"
import {
  sessionDoubler,
  type OpenedDoublerGame,
  type SessionDoubler,
  type SessionDoublerDeps,
} from "../../../src/features/doubler/doublerReads"
import { openNewDoublerFlow } from "../../../src/features/doubler/NewDoublerScreen/newDoublerFlow"
import { operationRecord, testSession } from "../../support/operations"

/** These tests build no client: a read would fail them. */
const noReads = () => Promise.reject(new WalletError("invariant", "no reads in this test"))

/** A session doubler over the test page's queries, with nothing to read or sign unless a test gives it. */
const doublerOver = (deps: Partial<SessionDoublerDeps>) =>
  sessionDoubler({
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
  prover: { ...testSession().page.prover, runBackground: <T>(start: () => Promise<T>) => start() },
  cancelled: () => false,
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

const GAME: DoublerGameParams = { variant: "classic", seed: 10n, feeBps: 500n, treasury: 1_000n }
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)

function flowOpening(open: SessionDoubler["open"]) {
  const session = testSession()
  return openNewDoublerFlow({
    operations: session.operations,
    page: session.page,
    doubler: { ...session.doubler, open },
  })
}

const opened = async (): Promise<OpenedDoublerGame> => ({
  link: { secret: new Fr(1n), classId: new Fr(2n), chainId: 1, rollupVersion: 1, seed: SEED },
  game: AztecAddress.fromNumberUnsafe(7),
  shortFragment: encodeLinkFragment(LinkKind.Doubler, SEED),
  txHash: `0x${"ab".repeat(32)}`,
})

describe("openNewDoublerFlow", () => {
  it("opens the confirmed terms and keeps the game's short link", async () => {
    const asked: DoublerGameParams[] = []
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
    expect(short).toMatchObject({ kind: LinkKind.Doubler, seed: SEED })
    expect(flow.state.get().confirming).toBeUndefined()
  })

  it("keeps the confirm sheet with the failure's code when the open fails", async () => {
    const flow = flowOpening(() => Promise.reject(new WalletError("tx.failed")))
    flow.confirm(GAME)
    await flow.open()
    expect(flow.state.get()).toMatchObject({ confirming: GAME, opening: false, error: "tx.failed" })
    expect(flow.state.get().opened).toBeUndefined()
  })

  it("does not open twice while an open runs", async () => {
    let calls = 0
    const flow = flowOpening(() => {
      calls++
      return opened()
    })
    flow.confirm(GAME)
    await Promise.all([flow.open(), flow.open()])
    expect(calls).toBe(1)
  })

  it("lists the open as an operation", async () => {
    const flow = flowOpening(opened)
    flow.confirm(GAME)
    await flow.open()
    const record = testSession()
      .operations.view.get()
      .records.find((r) => r.flow === "doubler-open")
    expect(operationRecord(record?.operationId)).toBeDefined()
  })
})

describe("sessionDoubler.open", () => {
  it("saves the game's record under its operation before the send", async () => {
    const saved: DoublerGameRecord[] = []
    const games: DoublerGames = {
      ready: Promise.resolve(),
      view: memoryStore<RecordSet<DoublerGameRecord>>({ records: [], loaded: true, failed: false })
        .readonly,
      put: async (record) => {
        saved.push(record)
      },
    }
    let savedAtSend: number | undefined
    const rows: unknown[] = []
    const doubler = doublerOver({
      games,
      operator: operatorOf(),
      now: () => 1_000,
      fakes: {
        async doublerOpen(_game, save) {
          const created = await opened()
          await save(created)
          savedAtSend = saved.length
          return created
        },
      },
    })
    const created = await doubler.open(GAME, handle("op-1", rows))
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
        kind: "doubler-open",
        payload: expect.objectContaining({
          game: encodeDoublerInline(created.link),
          amountAtomic: String(GAME.treasury),
        }),
      },
    ])
  })

  it("refuses a visitor, who has no account to play from", async () => {
    const doubler = doublerOver({})
    await expect(doubler.open(GAME, handle("op-2"))).rejects.toMatchObject({
      code: "wallet.notReady",
    })
  })
})
