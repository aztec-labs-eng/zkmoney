// @vitest-environment node
/** How many messages one withdrawal carries: read behind the rail's readiness, and again on a failure. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { registrationPendingError } from "../../../src/engine/sponsorship/registrationRail"
import { railPendingOf, sponsoredRail } from "../../../src/engine/sponsorship/sponsoredRail"
import { withdrawalCapacity } from "../../../src/engine/sponsorship/withdrawalCapacity"
import { memoryStore } from "../../../src/engine/store/store"

const TOKEN = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
const OPEN = await buildClaimFpcPolicy([
  { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
])
const PER_CALL = await buildClaimFpcPolicy([
  { kind: KIND_BY_ADDRESS, target: Fr.ONE, selector: Fr.ONE, max_fee: 1n },
])
const SEVERAL = sponsoredWithdrawalCapacity(OPEN, TOKEN)
const ONE = sponsoredWithdrawalCapacity(PER_CALL, TOKEN)

/** Longer than a read may take, and than the longest wait before the next one. */
const A_WHILE = 5 * 60_000

const down = async () => {
  throw new Error("node down")
}

/** An account's rail and capacity, over what its sponsor and its token's class read answer now. */
function account(answers: {
  policy?: () => Promise<typeof OPEN>
  artifact?: () => Promise<typeof TOKEN>
}) {
  const reads = { policy: async () => OPEN, artifact: async () => TOKEN, ...answers }
  const artifact = vi.fn(() => reads.artifact())
  const session = {
    page: {
      query: queries({
        pace: createPace({ signalled: true }),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
      sponsors: { context: async () => ({ policy: await reads.policy() }) },
      chain: { oxideTuple: { read: async () => ({ l2Token: `0x${"1b".repeat(32)}` }) } },
    },
    milestones: { passed: () => memoryStore(true).readonly },
  } as unknown as Parameters<typeof sponsoredRail>[1]
  const needs = {
    wallet: fixed("wallet", {} as ObsidionWallet),
    account: fixed("account", {} as ObsidionAccount),
    contractService: fixed("contractService", {
      getArtifactForContract: artifact,
    } as unknown as ContractService),
  }
  const rail = sponsoredRail(needs, session)
  const capacity = withdrawalCapacity(needs, session, rail)
  return { reads, artifact, rail, capacity, pending: () => railPendingOf(rail.get()) }
}

const landed = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("withdrawalCapacity", () => {
  it("is what the sponsor's policy and the token let one transaction hold, read once", async () => {
    expect(SEVERAL).toBeGreaterThan(ONE)
    const { artifact, capacity } = account({})
    const off = capacity.subscribe(() => {})
    await landed()
    expect(capacity.get()).toMatchObject({ status: "ready", value: SEVERAL })
    off()
    await vi.advanceTimersByTimeAsync(A_WHILE)
    capacity.subscribe(() => {})
    await landed()
    expect(artifact).toHaveBeenCalledTimes(1)
  })

  it("follows a new sponsor on a refresh, and the rail stays ready", async () => {
    const { reads, capacity, pending } = account({})
    capacity.subscribe(() => {})
    await landed()
    reads.policy = async () => PER_CALL
    capacity.refresh()
    await landed()
    expect(capacity.get()).toMatchObject({ status: "ready", value: ONE })
    expect(pending()).toBe(false)
  })

  it("leaves the rail's readiness alone: that reads no token", async () => {
    const { artifact, rail, pending } = account({ artifact: () => new Promise(() => {}) })
    rail.subscribe(() => {})
    await landed()
    expect(pending()).toBe(false)
    expect(artifact).not.toHaveBeenCalled()
  })

  it.each([
    ["waits on its registration", registrationPendingError({ pending: "message" }), "message"],
    ["could not be read", new Error("node down"), "read-error"],
  ])("is unread, and asks for no token, while the rail %s", async (_case, error, waiting) => {
    const { artifact, capacity, pending } = account({
      policy: async () => {
        throw error
      },
    })
    capacity.subscribe(() => {})
    await landed()
    expect(pending()).toEqual({ pending: waiting })
    expect(capacity.get()).toMatchObject({ status: "pending", refreshing: false })
    expect(artifact).not.toHaveBeenCalled()
  })

  it("fails on a token that cannot be read or never answers, then answers when it can", async () => {
    for (const artifact of [down, () => new Promise<never>(() => {})]) {
      const { reads, capacity, pending } = account({ artifact })
      capacity.subscribe(() => {})
      await vi.advanceTimersByTimeAsync(A_WHILE)
      expect(capacity.get().status).toBe("failed")
      expect(pending()).toBe(false)
      reads.artifact = async () => TOKEN
      await vi.advanceTimersByTimeAsync(A_WHILE)
      expect(capacity.get()).toMatchObject({ status: "ready", value: SEVERAL })
    }
  })

  it("keeps what a later read found when a slow one answers after it", async () => {
    let answerLate = (_policy: typeof OPEN) => {}
    const { reads, capacity } = account({})
    await capacity.read()
    reads.policy = () => new Promise((resolve) => (answerLate = resolve))
    capacity.subscribe(() => {})
    capacity.refresh()
    await vi.advanceTimersByTimeAsync(0)
    reads.policy = async () => OPEN
    await vi.advanceTimersByTimeAsync(A_WHILE)
    answerLate(PER_CALL)
    await landed()
    expect(capacity.get()).toEqual({ status: "ready", value: SEVERAL, refreshing: false })
  })

  it("says a refresh failed beside the answer it keeps, and the rail stays ready", async () => {
    const { reads, capacity, pending } = account({})
    capacity.subscribe(() => {})
    await landed()
    reads.artifact = down
    capacity.refresh()
    await landed()
    expect(capacity.get()).toMatchObject({ status: "ready", error: expect.any(Error) })
    expect(pending()).toBe(false)
  })
})
