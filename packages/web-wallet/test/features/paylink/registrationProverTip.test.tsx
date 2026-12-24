// Guards: Faster only on a rail that takes its latency tip; Standard when the note cannot cover
// the tip; no decision on an unread schedule.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { fixed, type WithdrawalSpeedupEstimate } from "@obsidion/front-core"
import { fundingOffers } from "@obsidion/wallet-features/flows/paylink/fundingOffer"
import {
  useRegistrationSpeed,
  type RegistrationSpeed,
} from "@obsidion/wallet-features/flows/paylink/useRegistrationSpeed"
import copy from "@obsidion/wallet-features/paylink/registrationSpeed.copy"
import { useSession } from "../../../src/session/session"
import { assignReads } from "../../support/fakeReads"
import { openTestSession } from "../../support/session"
import { closeTestSession, pageRoot } from "../../support/page"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const AZTEC = 10n ** 18n
const TICKET = { fee: dai(0.5), min: 0n }
/** The source executor's withdrawal fee. */
const FEE = dai(0.2)
/** The burn with no tip: the ticket's fee, the bridge remainder and the withdrawal fee. */
const BURN = dai(0.71)
/** A latency cap above what the offer's release tips its prover. */
const COVERING = 2_000n * AZTEC
/** The fake chains' time, in seconds. */
const NOW = 2_000_000_000n
/** Where a burn lands: a checkpoint a tip speeds up by 10 minutes for certain. */
const ESTIMATE = {
  epoch: 10,
  checkpointIndex: 3,
  standardAt: Number(NOW) + 2_700,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 2_100,
  worstSpeedupSeconds: 600,
  speedupSeconds: 600,
  confidence: "measured",
  pastTipCutoff: false,
} as unknown as WithdrawalSpeedupEstimate

/**
 * The L1 a quote reads: its gas price and ETH's, and the fees and fee asset price of a relay. At
 * these, Faster costs 0.68 DAI and its release offers the prover 1153.53 AZTEC.
 */
const L1 = {
  getGasPrice: async () => 10n ** 8n,
  multicall: async ({ contracts }: { contracts: { functionName: string }[] }) =>
    contracts.map(({ functionName }) =>
      functionName === "latestRoundData"
        ? [1n, 2_500n * 10n ** 8n, 0n, NOW - 60n, 1n]
        : functionName === "decimals"
        ? 8
        : NOW,
    ),
  readContract: async () => 5_000_000n,
  getBlock: async () => ({ timestamp: NOW, baseFeePerGas: 2_000_000_000n }),
  estimateMaxPriorityFeePerGas: async () => 100_000_000n,
  getBlockNumber: async () => 0n,
  getFeeHistory: async () => ({ baseFeePerGas: [1_000_000_000n, 1_000_000_000n] }),
}
/** A node that names the rollup a relay's quote prices the fee asset on, and dates it. */
const NODE = {
  getL1ContractAddresses: async () => ({
    rollupAddress: EthAddress.fromString(`0x${"70".repeat(20)}`),
  }),
  getBlockData: async () => ({ header: { globalVariables: { timestamp: NOW } } }),
}

describe("useRegistrationSpeed", () => {
  let container: HTMLDivElement
  let root: Root
  let seen: RegistrationSpeed

  function Harness(props: Partial<Parameters<typeof useRegistrationSpeed>[1]>) {
    seen = useRegistrationSpeed(useSession(), {
      active: true,
      noteAmount: dai(4),
      schedule: TICKET,
      withdrawalFee: FEE,
      ...props,
    })
    return null
  }
  /**
   * A session whose funding claims ride a rail that takes latency tips up to `maxLatencyTip`, and
   * whose burn lands where `estimate` answers.
   */
  const funding = (
    maxLatencyTip: bigint,
    estimate: () => Promise<WithdrawalSpeedupEstimate> = async () => ESTIMATE,
  ) => {
    const session = openTestSession({
      wallet: { node: NODE },
      contractService: {},
      sponsors: { rail: async () => ({ sponsor: { maxLatencyTip } }) } as never,
    })
    assignReads(session.page.chain, { l1Client: () => L1 })
    Object.assign(session.page, { speedupEstimator: fixed("speedupEstimator", { estimate }) })
    // The session's own offer reads its own services, not the ones given here.
    Object.defineProperty(session, "fundingOffer", { value: fundingOffers(session) })
  }
  const render = (props: Partial<Parameters<typeof useRegistrationSpeed>[1]>) =>
    act(async () => {
      root.render(<Harness {...props} />)
    })
  /** Once the first quote answered. */
  const quoted = () =>
    act(async () => {
      await vi.waitFor(() => expect(seen.choice.loading).toBe(false))
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
  })

  it("offers Faster at its proving fee on a rail that takes the offer's latency tip", async () => {
    funding(COVERING)
    await render({})
    await quoted()
    expect(seen.choice.offer?.proverTip).toBe(dai(0.68))
    await act(async () => seen.choice.setSpeed("faster"))
    expect(seen.decision).toMatchObject({ tip: dai(0.68), speed: "faster" })
    expect(seen.proverTip).toBe(dai(0.68))
  })

  it.each([
    ["takes no latency tip", 0n],
    ["takes less than the offer's latency tip", 1_000n * AZTEC],
  ])("offers no Faster, and commits no tip, on a rail that %s", async (_rail, maxLatencyTip) => {
    funding(maxLatencyTip)
    await render({ initialSpeed: "faster" })
    await quoted()
    expect(seen.choice.offer).toBeUndefined()
    expect(seen.decision).toMatchObject({ tip: 0n })
    expect(seen.proverTip).toBe(0n)
  })

  it("falls back to Standard when the note cannot cover the tip", async () => {
    funding(COVERING)
    await render({ noteAmount: BURN + dai(0.68) })
    await quoted()
    expect(seen.outcome.blocked).toBe(copy.tipBlocked)
    expect(seen.choice.speed).toBe("standard")
    expect(seen.proverTip).toBe(0n)
  })

  it("settles a tap before the quote on Standard, and a later quote keeps it", async () => {
    let answer: (value: WithdrawalSpeedupEstimate) => void = () => {}
    funding(COVERING, () => new Promise((resolve) => (answer = resolve)))
    await render({})
    expect(seen.decision).toBeUndefined()
    let settled: unknown
    await act(async () => void (settled = seen.settle()))
    expect(settled).toEqual({ tip: 0n, speed: "standard", withdrawalFee: FEE, picks: 0 })
    expect(seen.choice.speed).toBe("standard")
    await act(async () => answer(ESTIMATE))
    await quoted()
    await act(async () => {
      await vi.waitFor(() => expect(seen.choice.offer?.proverTip).toBe(dai(0.68)))
    })
    expect(seen.decision).toEqual({ tip: 0n, speed: "standard", withdrawalFee: FEE, picks: 0 })
  })

  it("decides nothing while the schedule is unread, or while inactive", async () => {
    funding(COVERING)
    await render({ schedule: undefined })
    await quoted()
    expect(seen.decision).toBeUndefined()
    await render({ active: false })
    expect(seen.decision).toBeUndefined()
  })
})
