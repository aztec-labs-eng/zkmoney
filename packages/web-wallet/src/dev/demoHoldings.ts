/**
 * The demo's holdings, read from `demoHoldings.json` so no holding is named in code: their bridges
 * and features, the profile's listings, their figures, and moves in every state the rows and the
 * detail sheet show.
 */
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { bridgeOfTuple } from "@obsidion/core/oxide"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { HoldingFigures, HoldingListing } from "@obsidion/front-core/holdings"
import type { MoveEvent, MoveRecord } from "@obsidion/front-core/moves"
import type { Hash, Hex } from "viem"
import fixture from "./demoHoldings.json"

const MAIN_BRIDGE = "brg-main-demo"
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** `deployment` with the demo's holding bridges and features; its first bridge is Main's. */
export function withDemoHoldings(
  deployment: OxideDeployment,
  main: OxideEnvTuple,
): OxideDeployment {
  const [first, ...rest] = deployment.bridges
  const bridges = fixture.holdings.map((p) =>
    bridgeOfTuple({
      ...main,
      bridgeId: p.bridgeId,
      portal: p.portal,
      token: p.token,
      underlying: p.held,
      l2Token: p.l2Token,
    }),
  )
  return {
    ...deployment,
    bridges: [{ ...first!, id: MAIN_BRIDGE }, ...rest, ...bridges],
    features: [
      ...(deployment.features ?? []),
      {
        id: "fea-multistep-demo",
        project: "multi_step",
        bridges: {},
        contracts: fixture.multiStep,
        variables: {},
      },
      ...fixture.holdings.map((p) => ({
        id: p.featureId,
        project: "position",
        bridges: { main: MAIN_BRIDGE, position: p.bridgeId },
        contracts: {},
        variables: { conversion: p.conversion },
      })),
    ],
  }
}

/** The profile's `holdings`. */
export const DEMO_HOLDING_LISTINGS = fixture.holdings.map(
  ({ kind, featureId, held, portal, listing }) =>
    ({ kind, featureId, held, portal, ...listing } as HoldingListing),
)

/** Each holding's figure, read at `now`. */
export const demoHoldingFigures = (now: number): HoldingFigures =>
  Object.fromEntries(
    fixture.holdings.map(({ featureId, figure }) => [
      featureId,
      {
        ...figure,
        sharePrice: BigInt(figure.sharePrice),
        usdPerAsset: BigInt(
          "usdPerAsset" in figure && figure.usdPerAsset ? figure.usdPerAsset : 10n ** 18n,
        ),
        readAt: now,
      },
    ]),
  )

/** The shares each holding holds, by its L2 token. */
export const DEMO_HOLDING_SHARES = fixture.holdings.map((p) => ({
  l2Token: p.l2Token,
  shares: BigInt(p.shares),
}))

const [sky, usdc] = fixture.holdings
const atomic = (dollars: number) => BigInt(dollars) * 10n ** 18n
const fill = (seed: string) => `0x${seed.repeat(32).slice(0, 64)}` as Hex

/** A move with its burn, and the events that carry the move to its phase. */
export interface DemoMove {
  burn: Omit<WithdrawalRecord, "networkId">
  record: Omit<MoveRecord, "phase" | "startTime">
  events: MoveEvent[]
}

function move(
  id: string,
  featureId: string,
  direction: "in" | "out",
  amount: bigint,
  burn: Partial<WithdrawalRecord>,
  events: MoveEvent[],
): DemoMove {
  const tips = WITHDRAW_RELAYER_TIP * 2n
  return {
    burn: {
      localId: id,
      recipient: fixture.multiStep.multiStepExecutor as Hex,
      amount: (amount / 10n ** 18n).toString(),
      rawAmount: amount.toString(),
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      recipientProvenance: "saved-recipient",
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      phase: "submitting",
      startTime: 0,
      ...burn,
    },
    record: {
      id,
      featureId,
      direction,
      amount,
      quote: {
        direction,
        amount,
        proverTip: WITHDRAW_RELAYER_TIP,
        relayerTip: WITHDRAW_RELAYER_TIP,
        minPayout: WITHDRAW_RELAYER_TIP,
        gasUsed: 400_000n,
        maxFeePerGas: 2_000_000_000n,
        usdPerEth: 300_000_000_000n,
        baseFee: 1_000_000_000n,
        priorityFee: 1_000_000_000n,
        routed: amount - tips,
        conversionFee: 0n,
        conversionOut: amount - tips,
        conversionMinOut: amount - tips,
        expectedOut: ((amount - tips) * 94n) / 100n,
        minOut: ((amount - tips) * 93n) / 100n,
        routeGas: 250_000n,
      },
      route: { steps: ["convert", "deposit", "portalDeposit"], payloadBytes: 512 },
      nonce: fill("d1"),
      recipientCommitment: fill("c0"),
      scanFrom: 1n,
    },
    events,
  }
}

const claimed = (seed: string, amount: bigint): MoveEvent[] => [
  { type: "burned" },
  { type: "released", txHash: fill(`${seed}a`) as Hash },
  {
    type: "depositSeen",
    txHash: fill(`${seed}b`) as Hash,
    deposit: { inboxIndex: 7n, amount, messageKey: fill(`${seed}c`) },
  },
  { type: "claimed" },
]

/** A claimed move into each holding, one on its way, and one only recovery returns. */
export function demoMoves(now: number): DemoMove[] {
  return [
    move(
      "move_demo_1",
      sky!.featureId,
      "in",
      atomic(800),
      { phase: "done", startTime: now - 3 * DAY, l2TxHash: fill("a1") as Hash },
      claimed("1", atomic(800)),
    ),
    move(
      "move_demo_2",
      usdc!.featureId,
      "in",
      atomic(375),
      { phase: "done", startTime: now - 26 * HOUR, l2TxHash: fill("a2") as Hash },
      claimed("2", atomic(375)),
    ),
    move(
      "move_demo_3",
      usdc!.featureId,
      "in",
      atomic(120),
      { phase: "l2_mined", startTime: now - 6 * MINUTE, l2TxHash: fill("a3") as Hash },
      [{ type: "burned" }],
    ),
    move(
      "move_demo_4",
      sky!.featureId,
      "out",
      atomic(50),
      {
        phase: "finalizing_l1",
        startTime: now - 15 * DAY,
        minedAt: now - 15 * DAY,
        l2TxHash: fill("a4") as Hash,
      },
      [{ type: "burned" }],
    ),
  ]
}
