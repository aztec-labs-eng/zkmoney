// @vitest-environment node
// The node environment: jsdom's Uint8Array is not the one cbor-x decodes to, so a link fragment would not decode.
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore } from "@obsidion/front-core"
import {
  encodeRedEnvelopeInline,
  type RedEnvelopeClient,
  type RedEnvelopeView,
  type SettleResult,
} from "@obsidion/sdk"
import {
  sessionRedEnvelope,
  type SessionRedEnvelopeDeps,
} from "../../../src/features/redEnvelope/redEnvelopeReads"
import { openEnvelopeFlow } from "../../../src/features/redEnvelope/EnvelopeScreen/envelopeFlow"
import { testSession } from "../../support/operations"

const TOKEN = {
  address: "0x01",
  name: "Dai",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  price: 1,
  amount: 0,
}
/** Each test's own envelope: the session's operations are shared across the file. */
const fragmentOf = (n: bigint) =>
  encodeRedEnvelopeInline({ secret: new Fr(n), classId: new Fr(5n), chainId: 1, rollupVersion: 1 })

const config = {
  token: AztecAddress.ZERO,
  sender: AztecAddress.ZERO,
  total: 800n,
  shares: 8,
  unit: 1n,
  expiresAt: 10_000_000n,
  drandGenesis: 0n,
  settleDelay: 3n,
  message: "",
}
const state = { remaining: 500n, sharesLeft: 5, settled: 3, best: 150n, refunded: 0n }
/** Round 11 is out at 30s. */
const WAITING: RedEnvelopeView = {
  config,
  state,
  opened: [],
  pending: [{ mine: true, block: 1, targetRound: 11n }],
  nextRound: 11n,
  mine: { status: "pending", targetRound: 11n },
  fromMe: false,
}
const openedWith = (amount: bigint): RedEnvelopeView => ({
  ...WAITING,
  pending: [],
  nextRound: undefined,
  opened: [{ seq: 3, amount, mine: true }],
  mine: { status: "opened", amount, seq: 3 },
})

/** A fake envelope reading `view`, its settle and sweep as the test gives them. */
function fakeClient(start: RedEnvelopeView, parts: Partial<RedEnvelopeClient> = {}) {
  const held = { view: start }
  const client = {
    read: async () => held.view,
    settle: async (): Promise<SettleResult> => {
      throw new WalletError("invariant", "no settle in this test")
    },
    sweep: async () => 0n,
    ...parts,
  } as RedEnvelopeClient
  return { held, client }
}

/** A session red envelope over the test session, its clock at `clock.wall`, its seconds in `seconds`. */
function envelopeOver(client: RedEnvelopeClient, deps: Partial<SessionRedEnvelopeDeps> = {}) {
  const session = testSession()
  const clock = { wall: 1_000 }
  const seconds = memoryStore(1_000)
  const redEnvelope = sessionRedEnvelope({
    query: session.page.query,
    read: () => Promise.reject(new WalletError("invariant", "no reads in this test")),
    signer: null,
    operator: { session, rowBase: async () => ({ networkId: "test", token: TOKEN }) },
    envelopes: null,
    now: () => clock.wall,
    seconds: seconds.readonly,
    fakes: { redEnvelopeClient: () => client },
    ...deps,
  })
  const tick = (wall: number) => {
    clock.wall = wall
    seconds.set(wall)
  }
  return { redEnvelope, tick, session }
}

const shares = (fragment: string) =>
  testSession()
    .operations.view.get()
    .records.filter((r) => r.kind === "red-envelope-share" && r.payload.envelope === fragment)

describe("sessionRedEnvelope.follow", () => {
  it("settles once the claim's round is out, once, and files the share", async () => {
    const fragment = fragmentOf(11n)
    const settled: string[] = []
    const { held, client } = fakeClient(WAITING, {
      settle: async () => {
        settled.push("settle")
        held.view = openedWith(150n)
        return { txHash: `0x${"11".repeat(32)}`, mine: 150n }
      },
    })
    const { redEnvelope, tick } = envelopeOver(client)
    redEnvelope.follow(fragment)
    redEnvelope.follow(fragment)
    await redEnvelope.snapshot(fragment).read()
    expect(settled).toEqual([])
    tick(30_000)
    await vi.waitFor(() => expect(settled).toEqual(["settle"]))
    await vi.waitFor(() =>
      expect(shares(fragment)).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ amountAtomic: "150" }) }),
      ]),
    )
    // The screen follows the envelope on every read: its share is never settled or filed twice.
    redEnvelope.follow(fragment)
    tick(31_000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toEqual(["settle"])
    expect(shares(fragment)).toHaveLength(1)
  })

  it("tries a failed settle again only after its backoff", async () => {
    const fragment = fragmentOf(12n)
    let calls = 0
    const { held, client } = fakeClient(WAITING, {
      settle: async () => {
        calls++
        if (calls === 1) throw new WalletError("redEnvelope.claimNotFound")
        held.view = openedWith(90n)
        return { txHash: `0x${"12".repeat(32)}`, mine: 90n }
      },
    })
    const { redEnvelope, tick } = envelopeOver(client)
    redEnvelope.follow(fragment)
    await redEnvelope.snapshot(fragment).read()
    tick(30_000)
    await vi.waitFor(() => expect(calls).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    tick(34_000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls).toBe(1)
    tick(35_000)
    await vi.waitFor(() => expect(calls).toBe(2))
    await vi.waitFor(() => expect(shares(fragment)).toHaveLength(1))
  })

  it("moves home a share another wallet's settle paid, and files it", async () => {
    const fragment = fragmentOf(13n)
    const swept: string[] = []
    const { client } = fakeClient(openedWith(70n), {
      sweep: async (options) => {
        swept.push("sweep")
        await options?.onTxHash?.(`0x${"13".repeat(32)}`, { expiresAtMs: Date.now() + 60_000 })
        return 70n
      },
    })
    const { redEnvelope } = envelopeOver(client)
    redEnvelope.follow(fragment)
    await vi.waitFor(() => expect(swept).toEqual(["sweep"]))
    await vi.waitFor(() =>
      expect(shares(fragment)).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ amountAtomic: "70" }) }),
      ]),
    )
    redEnvelope.follow(fragment)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(swept).toEqual(["sweep"])
  })

  it("files nothing when the claim address held nothing to move", async () => {
    const fragment = fragmentOf(14n)
    const { client } = fakeClient(openedWith(70n))
    const { redEnvelope } = envelopeOver(client)
    redEnvelope.follow(fragment)
    await redEnvelope.snapshot(fragment).read()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(shares(fragment)).toEqual([])
  })

  it("follows nothing for a visitor", async () => {
    const fragment = fragmentOf(15n)
    let calls = 0
    const { client } = fakeClient(WAITING, {
      settle: async () => {
        calls++
        return { txHash: "0x15" }
      },
    })
    const { redEnvelope, tick } = envelopeOver(client, { operator: null })
    redEnvelope.follow(fragment)
    await redEnvelope.snapshot(fragment).read()
    tick(30_000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls).toBe(0)
  })
})

describe("openEnvelopeFlow", () => {
  const CLOSED: RedEnvelopeView = { config, state, opened: [], pending: [], fromMe: false }

  it("claims a share, follows the claim, and reveals the share the chain holds", async () => {
    const fragment = fragmentOf(21n)
    const { held, client } = fakeClient(CLOSED, {
      claim: async (options) => {
        await options?.onTxHash?.(`0x${"21".repeat(32)}`, { expiresAtMs: Date.now() + 60_000 })
        held.view = WAITING
        return { txHash: `0x${"21".repeat(32)}` }
      },
    })
    const { redEnvelope, session } = envelopeOver(client, { operator: null })
    const flow = openEnvelopeFlow(
      { operations: session.operations, page: session.page, redEnvelope },
      fragment,
      true,
    )
    const leave = new AbortController()
    flow.start(leave.signal)
    await redEnvelope.snapshot(fragment).read()
    await flow.open()
    await vi.waitFor(() => expect(flow.state.get()).toMatchObject({ phase: "waiting", sent: true }))
    held.view = openedWith(150n)
    redEnvelope.snapshot(fragment).refresh()
    await vi.waitFor(() =>
      expect(flow.state.get()).toMatchObject({
        phase: "revealing",
        share: { amount: 150n, best: true },
      }),
    )
    flow.revealed()
    expect(flow.state.get().phase).toBe("revealed")
    leave.abort()
  })

  it("keeps the claim's failure code and claims nothing for a visitor", async () => {
    const fragment = fragmentOf(22n)
    let claims = 0
    const { client } = fakeClient(CLOSED, {
      claim: async () => {
        claims++
        throw new WalletError("redEnvelope.empty")
      },
    })
    const { redEnvelope, session } = envelopeOver(client, { operator: null })
    const parts = { operations: session.operations, page: session.page, redEnvelope }
    const visitor = openEnvelopeFlow(parts, fragment, false)
    await visitor.open()
    expect(claims).toBe(0)
    const flow = openEnvelopeFlow(parts, fragment, true)
    await flow.open()
    expect(claims).toBe(1)
    expect(flow.state.get()).toMatchObject({ phase: "idle", error: "redEnvelope.empty" })
  })
})
