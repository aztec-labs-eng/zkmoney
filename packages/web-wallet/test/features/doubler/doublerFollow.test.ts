// @vitest-environment node
// The node environment: jsdom's Uint8Array is not the one cbor-x decodes to, so a link fragment would not decode.
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore } from "@obsidion/front-core"
import { encodeDoublerInline, type DoublerClient } from "@obsidion/sdk"
import { sessionDoubler, type SessionDoublerDeps } from "../../../src/features/doubler/doublerReads"
import { openDoublerFlow } from "../../../src/features/doubler/DoublerScreen/doublerFlow"
import { testSession } from "../../support/operations"

/** A session doubler over the test page's queries, with nothing to read or sign unless a test gives it. */
const doublerOver = (deps: Partial<SessionDoublerDeps>) =>
  sessionDoubler({
    query: testSession().page.query,
    read: () => Promise.reject(new WalletError("invariant", "no reads in this test")),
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
const FRAGMENT = encodeDoublerInline({
  secret: new Fr(1n),
  classId: new Fr(2n),
  chainId: 1,
  rollupVersion: 1,
})
/** The test operator: the test session's operations, proving at once, filing rows on the test network. */
const operatorOf = () => ({
  operations: testSession().operations,
  prover: { ...testSession().page.prover, runBackground: <T>(start: () => Promise<T>) => start() },
  cancelled: () => false,
  rowBase: async () => ({ networkId: "test", token: TOKEN }),
})

describe("sessionDoubler.follow", () => {
  /** A doubler whose round 100 lands heads at wall time 2_000, over the test session's operations, with a row for bet `flip`. */
  async function following(heads: boolean, flip: bigint, claim = true) {
    const clock = { wall: 1_000 }
    const seconds = memoryStore(1)
    const session = testSession()
    const settled: string[] = []
    const doubler = doublerOver({
      now: () => clock.wall,
      seconds: seconds.readonly,
      operator: operatorOf(),
      fakes: {
        doublerReveal: async () => true,
        doublerClient: () =>
          ({
            settle: async () => {
              settled.push("settle")
              return { flip: 3n, heads: true, won: true, payout: 79n }
            },
          } as unknown as DoublerClient),
      },
    })
    const bet = crypto.randomUUID()
    await session.operations.begin({
      operationId: bet,
      flow: "doubler-play",
      summary: "$40 on heads",
      kind: "doubler-bet",
      payload: await doubler.payload(FRAGMENT, 40n, { flip, heads }),
    })
    const publish = async () => {
      clock.wall = 2_000
      seconds.set(2)
      await doubler.reveal("100").read()
      await vi.waitFor(() =>
        expect(record(bet)).toMatchObject({ payload: { outcome: expect.any(String) } }),
      )
    }
    const follow = () =>
      doubler.follow(FRAGMENT, { flip, heads, round: 100n, at: 2_000, payout: 79n, claim })
    return { settled, publish, follow, bet }
  }
  const record = (id: string) =>
    testSession()
      .operations.view.get()
      .records.find((r) => r.operationId === id)
  const claims = () =>
    testSession()
      .operations.view.get()
      .records.filter((r) => r.kind === "doubler-claim" && r.payload.game === FRAGMENT)

  it("starts a win's claim the moment its round is published, once, and marks the bet won", async () => {
    const { settled, publish, follow, bet } = await following(true, 3n)
    follow()
    follow()
    expect(settled).toEqual([])
    await publish()
    await vi.waitFor(() => expect(settled).toEqual(["settle"]))
    expect(record(bet)).toMatchObject({ payload: { outcome: "won" } })
    await vi.waitFor(() =>
      expect(claims()).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ amountAtomic: "79" }) }),
      ]),
    )
    // The screen follows the flip again each second after its round is out: it never claims twice.
    follow()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toEqual(["settle"])
    expect(claims()).toHaveLength(1)
  })

  it("sends nothing for a loss and marks the bet lost: the next bet's batch settles it", async () => {
    const { settled, publish, follow, bet } = await following(false, 4n)
    follow()
    await publish()
    expect(record(bet)).toMatchObject({ payload: { outcome: "lost" } })
    expect(settled).toEqual([])
  })
})

describe("sessionDoubler.follow: a pot game", () => {
  it("sends nothing for a win, whose player holds the pot, and marks the bet won", async () => {
    const session = testSession()
    const clock = { wall: 1_000 }
    const seconds = memoryStore(1)
    const settled: string[] = []
    const doubler = doublerOver({
      now: () => clock.wall,
      seconds: seconds.readonly,
      operator: operatorOf(),
      fakes: {
        doublerReveal: async () => true,
        doublerClient: () =>
          ({ settle: async () => void settled.push("settle") } as unknown as DoublerClient),
      },
    })
    const bet = crypto.randomUUID()
    await session.operations.begin({
      operationId: bet,
      flow: "doubler-play",
      summary: "$40 on heads",
      kind: "doubler-bet",
      payload: await doubler.payload(FRAGMENT, 40n, { flip: 7n, heads: true }),
    })
    doubler.follow(FRAGMENT, {
      flip: 7n,
      heads: true,
      round: 100n,
      at: 2_000,
      payout: 80n,
      claim: false,
    })
    clock.wall = 2_000
    seconds.set(2)
    await vi.waitFor(() =>
      expect(
        session.operations.view.get().records.find((r) => r.operationId === bet),
      ).toMatchObject({ payload: { outcome: "won" } }),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toEqual([])
  })
})

describe("openDoublerFlow: withdrawing a pot game's pot", () => {
  const E = 10n ** 18n
  /** A pot game this wallet's bet holds, or wins once its pending flip's round, long out, is read. */
  async function pot(over: { stake: bigint; pending?: boolean }) {
    const fragment = encodeDoublerInline({
      secret: new Fr(BigInt(Math.floor(Math.random() * 1e9))),
      classId: new Fr(2n),
      chainId: 1,
      rollupVersion: 1,
    })
    const calls: string[] = []
    const game = {
      pot: 40n * E,
      treasury: 100n * E,
      openedAt: BigInt(Math.floor(Date.now() / 1000)),
      stake: over.stake,
      heads: true,
      player: AztecAddress.ZERO,
      flips: 4n,
      holder: over.pending ? AztecAddress.ZERO : AztecAddress.fromBigIntUnsafe(0xb1n),
    }
    const config = {
      token: AztecAddress.ZERO,
      admin: AztecAddress.ZERO,
      seed: 10n * E,
      feeBps: 0n,
      variant: "pot" as const,
      drandGenesis: 1_727_521_075n,
      settleDelay: 3n,
    }
    const client = {
      game: async () => game,
      config: async () => config,
      maxTransfer: async () => undefined,
      chainTime: async () => 0n,
      pending: async () =>
        over.pending
          ? { flip: 4n, stake: over.stake, heads: true, mine: true, betBlock: 1, targetRound: 1n }
          : undefined,
      holding: async () => !over.pending,
      prepare: async () => undefined,
      history: async () => [],
      settle: async () => void calls.push("settle"),
      withdrawPot: async (options?: {
        onTxHash?: (h: string, t: { expiresAtMs: number }) => Promise<void>
      }) => {
        calls.push("withdrawPot")
        await options?.onTxHash?.(`0x${"cd".repeat(32)}`, { expiresAtMs: Date.now() + 60_000 })
        return `0x${"cd".repeat(32)}`
      },
    } as unknown as DoublerClient
    const session = testSession()
    const doubler = doublerOver({
      signer: () => Promise.reject(new WalletError("invariant", "this test signs nothing")),
      operator: operatorOf(),
      fakes: { doublerClient: () => client, doublerReveal: async () => true },
    })
    const flow = openDoublerFlow(
      { operations: session.operations, page: session.page, doubler },
      fragment,
      true,
    )
    const leave = new AbortController()
    flow.start(leave.signal)
    await doubler.snapshot(fragment).read()
    const rows = () =>
      session.operations.view
        .get()
        .records.filter((r) => r.kind === "doubler-withdraw-pot" && r.payload.game === fragment)
    return { flow, calls, rows, leave }
  }

  it("withdraws the pot this wallet holds, and files its row", async () => {
    const { flow, calls, rows, leave } = await pot({ stake: 0n })
    await flow.withdraw()
    expect(calls).toEqual(["withdrawPot"])
    expect(flow.state.get()).toMatchObject({ withdrawing: false, withdrawn: 40n * E })
    expect(rows()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ amountAtomic: String(40n * E) }),
      }),
    ])
    leave.abort()
  })

  it("settles the flip that won it first, then withdraws the doubled pot", async () => {
    const { flow, calls, rows, leave } = await pot({ stake: 40n * E, pending: true })
    await vi.waitFor(() => expect(flow.state.get().revealed).toMatchObject({ playerWon: true }))
    await flow.withdraw()
    expect(calls).toEqual(["settle", "withdrawPot"])
    expect(flow.state.get().withdrawn).toBe(80n * E)
    expect(rows()).toHaveLength(1)
    leave.abort()
  })
})

describe("openDoublerFlow: a play while this account's claim runs", () => {
  /** Another game: the follow tests count the claims of theirs. */
  const GAME = encodeDoublerInline({
    secret: new Fr(5n),
    classId: new Fr(2n),
    chainId: 1,
    rollupVersion: 1,
  })

  it("holds the open sheet until the claim lands, then plays the settled pot", async () => {
    const played: bigint[] = []
    const game = {
      pot: 10n,
      treasury: 100n,
      openedAt: BigInt(Math.floor(Date.now() / 1000)),
      stake: 0n,
      heads: true,
      player: AztecAddress.ZERO,
      flips: 4n,
    }
    const config = {
      token: AztecAddress.ZERO,
      admin: AztecAddress.ZERO,
      seed: 10n,
      feeBps: 250n,
      drandGenesis: 1_727_521_075n,
      settleDelay: 3n,
    }
    const client = {
      game: async () => game,
      config: async () => config,
      maxTransfer: async () => undefined,
      chainTime: async () => 0n,
      pending: async () => undefined,
      prepare: async () => undefined,
      sweep: async () => 0n,
      play: async (_heads: boolean, pot: bigint) => {
        played.push(pot)
        throw new WalletError("tx.failed", "this test sends nothing")
      },
    } as unknown as DoublerClient
    const session = testSession()
    const doubler = doublerOver({ operator: operatorOf(), fakes: { doublerClient: () => client } })
    const claim = crypto.randomUUID()
    await session.operations.begin({
      operationId: claim,
      flow: "doubler-claim",
      summary: "$19 winnings",
      kind: "doubler-claim",
      payload: { networkId: "test", token: TOKEN, amountAtomic: "19", game: GAME },
    })
    const flow = openDoublerFlow(
      { operations: session.operations, page: session.page, doubler },
      GAME,
      true,
    )
    const leave = new AbortController()
    flow.start(leave.signal)
    await doubler.snapshot(GAME).read()
    flow.openSheet(10n)
    await flow.play()
    expect(played).toEqual([])
    expect(flow.state.get()).toMatchObject({
      sheet: true,
      offered: 10n,
      collecting: true,
      paying: false,
    })
    await session.operations.apply(claim, { type: "settled", at: Date.now() })
    await vi.waitFor(() => expect(flow.state.get().collecting).toBe(false))
    await flow.play()
    expect(played).toEqual([10n])
    leave.abort()
  })
})
