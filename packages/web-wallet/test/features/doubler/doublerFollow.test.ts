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
  prover: { runBackground: <T>(start: () => Promise<T>) => start() },
  rowBase: async () => ({ networkId: "test", token: TOKEN }),
})

describe("sessionDoubler.follow", () => {
  /** A doubler whose round 100 lands heads at wall time 2_000, over the test session's operations, with a row for bet `flip`. */
  async function following(heads: boolean, flip: bigint) {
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
      doubler.follow(FRAGMENT, { flip, heads, round: 100n, at: 2_000, payout: 79n })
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
