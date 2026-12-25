// @vitest-environment node
/** The sponsored-rail check: asked while subscribed and pending, waiting out a message import. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import {
  DEFAULT_CONTRACTS,
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  buildClaimFpcPolicy,
  getHardcodedArtifact,
  sponsoredWithdrawalCapacity,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { registrationPendingError } from "../../../src/engine/sponsorship/registrationRail"
import { createMilestones, type Milestones } from "../../../src/engine/runtime/milestones"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import {
  railCapacityOf,
  railPendingOf,
  sponsoredRail,
  sponsoredRailPending,
  type RailAnswer,
} from "../../../src/engine/sponsorship/sponsoredRail"
import { createCatchUp } from "../../../src/engine/store/catchUp"
import { memoryStore } from "../../../src/engine/store/store"

const MESSAGE: RailAnswer = { pending: "message" }
const IMPORT: RailAnswer = { pending: "import", messageHash: Fr.ONE }
const READY: RailAnswer = { pending: false, withdrawalCapacity: 1 }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const booted: Milestones[] = []
afterEach(() => booted.splice(0).forEach((m) => m.stop()))

/**
 * A rail whose reads answer `answers` in turn, then the last one again. Its first balance is in
 * unless `balanced` is false.
 */
function rail(answers: RailAnswer[], read?: typeof sponsoredRailPending, { balanced = true } = {}) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() })
  const milestones = createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 })
  booted.push(milestones)
  if (balanced) {
    milestones.mark("firstBalance")
    milestones.mark("depositsReplayed")
  }
  let imported = () => {}
  let reads = 0
  const entry = sponsoredRail(
    {
      wallet: fixed("wallet", { node: {} } as ObsidionWallet),
      contractService: fixed("contractService", {} as ContractService),
      account: fixed("account", {} as ObsidionAccount),
    },
    { page: { query }, milestones } as unknown as Parameters<typeof sponsoredRail>[1],
    {
      read: read ?? (async () => answers[Math.min(reads++, answers.length - 1)]!),
      imported: () => new Promise<boolean>((resolve) => (imported = () => resolve(true))),
    },
  )
  return {
    reads: () => reads,
    pace,
    milestones,
    imported: () => imported(),
    entry,
    value: () => {
      const s = entry.get()
      return s.status === "ready" ? s.value : undefined
    },
  }
}

describe("sponsoredRail", () => {
  it("asks again on each poll while subscribed, and stops when the last subscriber leaves", async () => {
    const r = rail([MESSAGE])
    const off = r.entry.subscribe(() => {})
    await settle()
    r.pace.wake()
    await settle()
    expect([r.reads(), r.value()]).toEqual([2, MESSAGE])

    off()
    r.pace.wake()
    await settle()
    expect(r.reads()).toBe(2)
  })

  it("stops asking once the account can ride the rail", async () => {
    const r = rail([MESSAGE, READY])
    const off = r.entry.subscribe(() => {})
    await settle()
    r.pace.wake()
    await settle()
    r.pace.wake()
    await settle()
    expect([r.reads(), r.value()]).toEqual([2, READY])
    off()
  })

  it("reads nothing until the balance has settled, so the balance's reads go first", async () => {
    const r = rail([READY], undefined, { balanced: false })
    const off = r.entry.subscribe(() => {})
    await settle()
    expect(r.reads()).toBe(0)

    r.milestones.mark("firstBalance")
    await settle()
    expect(r.reads()).toBe(0)

    r.milestones.mark("depositsReplayed")
    await settle()
    expect([r.reads(), r.value()]).toEqual([1, READY])
    off()
  })

  it("waits for the balance on its first read only, so a refresh reads at once", async () => {
    vi.useFakeTimers()
    try {
      const r = rail([MESSAGE], undefined, { balanced: false })
      r.milestones.mark("firstBalance")
      const off = r.entry.subscribe(() => {})
      await vi.advanceTimersByTimeAsync(9_999)
      expect(r.reads()).toBe(0)
      // The deposit replay never lands: its wait runs out.
      await vi.advanceTimersByTimeAsync(1)
      expect(r.reads()).toBe(1)

      r.entry.refresh()
      await vi.advanceTimersByTimeAsync(0)
      expect(r.reads()).toBe(2)
      off()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps a read that cannot answer as read-error", async () => {
    const r = rail([], sponsoredRailPending)
    expect(await r.entry.read()).toEqual({ pending: "read-error" })
  })

  it("asks again once the message imports", async () => {
    const r = rail([IMPORT, MESSAGE])
    const read = r.entry.read()
    await settle()
    expect(r.reads()).toBe(1)
    r.imported()
    expect(await read).toEqual(MESSAGE)
    expect(r.reads()).toBe(2)
  })
})

describe("how many messages the rail carries", async () => {
  const token = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const olderToken = {
    ...token,
    functions: token.functions.filter(({ name }) => name !== "withdraw_batch"),
  }
  const open = await buildClaimFpcPolicy([
    { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
  ])
  const perCall = await buildClaimFpcPolicy([
    { kind: KIND_BY_ADDRESS, target: Fr.ONE, selector: Fr.ONE, max_fee: 1n },
  ])
  const down = async () => {
    throw new Error("node down")
  }

  /** What a session reads of its rail, over the sponsor's `context` and the deployment's token. */
  async function readRail(context: () => Promise<unknown>, artifact: () => Promise<unknown>) {
    const { entry } = rail([], ({ session }) =>
      sponsoredRailPending({
        session: {
          ...session,
          page: {
            sponsors: { context },
            chain: { oxideTuple: { read: async () => ({ l2Token: `0x${"1b".repeat(32)}` }) } },
          },
        },
        contractService: { getArtifactForContract: artifact },
      } as unknown as Parameters<typeof sponsoredRailPending>[0]),
    )
    await entry.read()
    return entry.get()
  }

  it("is what the policy and the token let one transaction hold", async () => {
    const carries = sponsoredWithdrawalCapacity(open, token)
    expect(carries).toBeGreaterThan(1)
    const state = await readRail(
      async () => ({ policy: open }),
      async () => token,
    )
    expect(railCapacityOf(state)).toBe(carries)
    expect(railPendingOf(state)).toBe(false)
  })

  it.each([
    ["a policy that budgets each call", perCall, async () => token],
    ["a token with no call that holds several", open, async () => olderToken],
    ["a token that cannot be read", open, down],
  ])("is one, on a ready rail, for %s", async (_case, policy, artifact) => {
    const state = await readRail(async () => ({ policy }), artifact)
    expect(railCapacityOf(state)).toBe(1)
    expect(railPendingOf(state)).toBe(false)
  })

  it.each([
    ["waits on its registration", registrationPendingError({ pending: "message" }), "message"],
    ["could not be read", new Error("node down"), "read-error"],
  ])("is unknown while the rail %s", async (_case, error, pending) => {
    const state = await readRail(
      async () => {
        throw error
      },
      async () => token,
    )
    expect(railCapacityOf(state)).toBeUndefined()
    expect(railPendingOf(state)).toEqual({ pending })
  })
})
