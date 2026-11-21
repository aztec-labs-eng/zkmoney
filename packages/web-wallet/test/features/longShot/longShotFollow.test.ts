// @vitest-environment node
// The node environment: jsdom's Uint8Array is not the one cbor-x decodes to, so a link fragment would not decode.
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore } from "@obsidion/front-core"
import { encodeLongShotInline, type LongShotClient } from "@obsidion/sdk"
import {
  sessionLongShot,
  type SessionLongShotDeps,
} from "../../../src/features/longShot/longShotReads"
import { openLongShotFlow } from "../../../src/features/longShot/LongShotScreen/longShotFlow"
import { testSession } from "../../support/operations"

/** A session Long shot over the test page's queries, with nothing to read or sign unless a test gives it. */
const longShotOver = (deps: Partial<SessionLongShotDeps>) =>
  sessionLongShot({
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
const FRAGMENT = encodeLongShotInline({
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

describe("sessionLongShot.follow", () => {
  /** A 100x bet of 1 for prize 99 on a pot of 500 whose round 100 draws `draw` at wall time 2_000. */
  async function following(draw: bigint, bet: bigint) {
    const clock = { wall: 1_000 }
    const seconds = memoryStore(1)
    const session = testSession()
    const settled: string[] = []
    const longShot = longShotOver({
      now: () => clock.wall,
      seconds: seconds.readonly,
      operator: operatorOf(),
      fakes: {
        longShotReveal: async () => draw,
        longShotClient: () =>
          ({
            settle: async () => {
              settled.push("settle")
              return { bet, pot: 500n, stake: 1n, prize: 99n, won: true, payout: 95n }
            },
          } as unknown as LongShotClient),
      },
    })
    const id = crypto.randomUUID()
    await session.operations.begin({
      operationId: id,
      flow: "longshot-bet",
      summary: "$1 at 100x",
      kind: "longshot-bet",
      payload: await longShot.payload(FRAGMENT, 1n, { bet, pot: 500n }),
    })
    const publish = async () => {
      clock.wall = 2_000
      seconds.set(2)
      await longShot.reveal("100").read()
      await vi.waitFor(() =>
        expect(record(id)).toMatchObject({ payload: { outcome: expect.any(String) } }),
      )
    }
    const follow = () =>
      longShot.follow(FRAGMENT, {
        bet,
        pot: 500n,
        stake: 1n,
        prize: 99n,
        round: 100n,
        at: 2_000,
        payout: 95n,
      })
    return { settled, publish, follow, id }
  }
  const record = (id: string) =>
    testSession()
      .operations.view.get()
      .records.find((r) => r.operationId === id)
  const claims = () =>
    testSession()
      .operations.view.get()
      .records.filter((r) => r.kind === "longshot-claim" && r.payload.game === FRAGMENT)

  it("starts a win's claim the moment its round is published, once, and marks the bet won", async () => {
    // 100 draws 0 on a span of 100 (prize 99 + stake 1): below the stake of 1.
    const { settled, publish, follow, id } = await following(100n, 3n)
    follow()
    follow()
    expect(settled).toEqual([])
    await publish()
    await vi.waitFor(() => expect(settled).toEqual(["settle"]))
    expect(record(id)).toMatchObject({ payload: { outcome: "won" } })
    await vi.waitFor(() =>
      expect(claims()).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ amountAtomic: "95" }) }),
      ]),
    )
    // The screen follows the bet again each second after its round is out: it never claims twice.
    follow()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toEqual(["settle"])
    expect(claims()).toHaveLength(1)
  })

  it("sends nothing for a loss and marks the bet lost: the next bet's batch settles it", async () => {
    const { settled, publish, follow, id } = await following(57n, 4n)
    follow()
    await publish()
    expect(record(id)).toMatchObject({ payload: { outcome: "lost" } })
    expect(settled).toEqual([])
  })
})

describe("openLongShotFlow", () => {
  /** Another game: the follow tests count the claims of theirs. */
  const GAME = encodeLongShotInline({
    secret: new Fr(5n),
    classId: new Fr(2n),
    chainId: 1,
    rollupVersion: 1,
  })
  const config = {
    token: AztecAddress.ZERO,
    admin: AztecAddress.ZERO,
    seed: 1_000n,
    feeBps: 500n,
    minStake: 10n,
    drandGenesis: 1_727_521_075n,
    settleDelay: 3n,
  }
  /** A game whose plays are recorded and sent nowhere; `pot` moves it under the sheet. */
  function flowOver(pot: { value: bigint }) {
    const played: Array<[bigint, bigint, bigint]> = []
    const client = {
      game: async () => ({
        pot: pot.value,
        treasury: 0n,
        openedAt: BigInt(Math.floor(Date.now() / 1000)),
        stake: 0n,
        prize: 0n,
        player: AztecAddress.ZERO,
        bets: 4n,
      }),
      config: async () => config,
      pending: async () => undefined,
      prepare: async () => undefined,
      sweep: async () => 0n,
      play: async (expected: bigint, stake: bigint, prize: bigint) => {
        played.push([expected, stake, prize])
        throw new WalletError(
          expected === pot.value ? "tx.failed" : "longShot.potMoved",
          "this test sends nothing",
        )
      },
    } as unknown as LongShotClient
    const session = testSession()
    const longShot = longShotOver({
      operator: operatorOf(),
      fakes: { longShotClient: () => client },
    })
    const flow = openLongShotFlow(
      { operations: session.operations, page: session.page, longShot },
      GAME,
      true,
    )
    return { flow, played, session, longShot }
  }

  it("holds the open sheet until this account's claim lands, then plays the offered shot", async () => {
    const { flow, played, session, longShot } = flowOver({ value: 1_000n })
    const claim = crypto.randomUUID()
    await session.operations.begin({
      operationId: claim,
      flow: "longshot-claim",
      summary: "$19 winnings",
      kind: "longshot-claim",
      payload: { networkId: "test", token: TOKEN, amountAtomic: "19", game: GAME },
    })
    const leave = new AbortController()
    flow.start(leave.signal)
    await longShot.snapshot(GAME).read()
    flow.openSheet(1_000n, 100n, 400n)
    expect(flow.state.get()).toMatchObject({
      sheet: true,
      offered: { pot: 1_000n, stake: 100n, prize: 400n, multiple: 5 },
    })
    await flow.play()
    expect(played).toEqual([])
    expect(flow.state.get()).toMatchObject({ collecting: true, paying: false })
    await session.operations.apply(claim, { type: "settled", at: Date.now() })
    await vi.waitFor(() => expect(flow.state.get().collecting).toBe(false))
    await flow.play()
    expect(played).toEqual([[1_000n, 100n, 400n]])
    expect(flow.state.get()).toMatchObject({ sheet: true, paying: false, error: "tx.failed" })
    leave.abort()
  })

  it("keeps the player's stake and multiplier on a pot that moved under the sheet", async () => {
    const pot = { value: 1_000n }
    const { flow, played, longShot } = flowOver(pot)
    const leave = new AbortController()
    flow.start(leave.signal)
    await longShot.snapshot(GAME).read()
    flow.openSheet(1_000n, 100n, 1_000n)
    pot.value = 2_000n

    await longShot.snapshot(GAME).read()
    await vi.waitFor(() => expect(longShot.snapshot(GAME).get()).toMatchObject({ status: "ready" }))
    longShot.snapshot(GAME).refresh()
    await vi.waitFor(() =>
      expect(longShot.snapshot(GAME).get()).toMatchObject({ value: { game: { pot: 2_000n } } }),
    )
    await flow.play()
    expect(played).toEqual([])
    expect(flow.state.get()).toMatchObject({ moved: 2_000n })
    flow.acceptMoved()
    expect(flow.state.get()).toMatchObject({
      moved: undefined,
      offered: { pot: 2_000n, stake: 100n, prize: 1_000n, multiple: 11 },
    })
    leave.abort()
  })
})
