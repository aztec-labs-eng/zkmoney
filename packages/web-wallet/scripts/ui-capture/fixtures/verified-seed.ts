import { parseUnits, type Address, type Hex } from "viem"
import {
  deploymentOfTuples,
  VERIFIED_PROJECT,
  VERIFIED_ROLE,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple, OxideFeature, SIPADepositPhase } from "@obsidion/core/types"
import {
  balanceScope,
  WalletError,
  type Session,
  type SipaDepositFields,
  type SipaOrigin,
} from "@obsidion/front-core"
import {
  DEMO_COMPLETE_ADDRESS,
  DEMO_L2_ADDRESS,
  DEMO_OXIDE_TUPLE,
} from "../../../src/dev/demoFixtures"
import { DEMO_DEPOSIT_FEE, DEMO_L1_TOKEN } from "../../../src/dev/fakeL1Rpc"
import { fixtureState } from "./control"
import { field, ROLLUP, TX_HASH } from "./data"

const UNIT = 10n ** 18n
const MINUTE = 60_000
const BRIDGE = "brg-verified-capture"
const l1 = (byte: string) => `0x${byte.repeat(20)}` as Address

const SIPA_FACTORY = l1("7b")
const IMPLEMENTATION = l1("7c")
const TABLE = l1("7d")

const FEATURE: OxideFeature = {
  id: "fea-verified-capture",
  project: VERIFIED_PROJECT,
  bridges: { [VERIFIED_ROLE]: BRIDGE },
  contracts: {
    depositSIPAFactory: SIPA_FACTORY,
    depositSIPAImplementation: IMPLEMENTATION,
    forwardingTable: TABLE,
  },
  variables: {},
}

/** The features document's `verifiedPortal`, which binds the feature. */
export const VERIFIED_PORTAL = {
  domain: "verified.capture.invalid",
  oxide: { verified: FEATURE.id },
}

const TUPLE: OxideEnvTuple = {
  ...DEMO_OXIDE_TUPLE,
  bridgeId: BRIDGE,
  portal: l1("7a"),
  l2Token: field("2b"),
  verification: {
    portalFactory: l1("7e"),
    credentials: field("2c"),
    depositAuth: field("2d"),
    policyId: 1,
    tier: 1,
    depositLimit: parseUnits("1000", 18).toString(),
  },
}

/** The Verified account's L2 token, which its balance is kept under. */
const VERIFIED_L2_TOKEN = TUPLE.l2Token

/** What the SIPAs of the verified table commit to. */
const ORIGIN: SipaOrigin = {
  protocol: "factory",
  sipaFactory: SIPA_FACTORY,
  implementation: IMPLEMENTATION,
  intentHash: field("5e") as Hex,
  resweepable: false,
  recoveryAccount: l1("7f"),
  recoveryCommitment: field("c0") as Hex,
  accountFactory: l1("ac"),
  forwardingTable: TABLE,
}

/** What the account holds, and the deposits to the verified table's addresses, newest last. */
const FIXTURES = {
  empty: { held: 0n, deposits: [] },
  funded: { held: 250n * UNIT, deposits: ["claimed"] },
  arriving: { held: 250n * UNIT, deposits: ["claimed", "sweeping", "pendingClaim"] },
} as const satisfies Record<string, { held: bigint; deposits: readonly SIPADepositPhase[] }>

type VerifiedFixture = keyof typeof FIXTURES

/**
 * `?verifiedFixture=<name>`, under a flow fixture: the manifest lists a verified bridge and its
 * `verified` feature, and the account holds `held` of the bridge's token after `deposits`.
 */
export function verifiedFixture(): VerifiedFixture | null {
  const name = new URLSearchParams(location.search).get("verifiedFixture")
  if (name === null || !fixtureState()) return null
  if (!Object.hasOwn(FIXTURES, name))
    throw new WalletError("invariant", `unknown verified fixture ${name}`)
  return name as VerifiedFixture
}

/** `pinned` with the verified bridge and the `verified` feature that binds it. */
export function verifiedDeployment({
  deployment,
  timestampMs,
}: PinnedOxideDeployment): PinnedOxideDeployment {
  const [first, ...rest] = [...deployment.bridges, ...(deployment.verifiedBridges ?? [])].map(
    (bridge) => bridge.tuple,
  )
  const next = deploymentOfTuples([
    { ...first!, features: [...(first!.features ?? []), FEATURE] },
    ...rest,
    TUPLE,
  ])
  return { deployment: next, pinned: next.bridges[0]!, timestampMs }
}

const AMOUNT = { claimed: "250", sweeping: "75", pendingClaim: "50" } as const

/** The `position`th deposit to a verified address, oldest first. */
function deposit(
  phase: keyof typeof AMOUNT,
  position: number,
  startTime: number,
  l1ChainId: number,
): SipaDepositFields {
  const amount = AMOUNT[phase]
  return {
    sipaAddress: l1(`a${position}`),
    recipientL2Address: DEMO_L2_ADDRESS,
    messageSecret: field("0d"),
    recipientHash: field("0e"),
    recoveryAddress: "",
    origin: ORIGIN,
    l1ChainId,
    networkId: ROLLUP,
    amount,
    tokenSymbol: "DAI",
    tokenAddress: DEMO_L1_TOKEN,
    tokenDecimals: 18,
    phase,
    startTime,
    ...(phase === "claimed" ? { endTime: startTime + 5 * MINUTE } : {}),
    ...(phase === "sweeping"
      ? {}
      : {
          inboxIndex: String(position + 1),
          netAmount: parseUnits(amount, 18).toString(),
          fee: DEMO_DEPOSIT_FEE.toString(),
          sweepTxHash: TX_HASH as Hex,
        }),
  }
}

/** The balance `fixture` holds under the demo account, and the deposits that made it. */
export async function seedVerified(session: Session, name: VerifiedFixture): Promise<void> {
  const { balanceStore, page, sipaDeposits } = session
  if (!balanceStore)
    throw new WalletError("wallet.notReady", "the verified fixture seeds an account")
  const { held, deposits } = FIXTURES[name]
  await balanceStore.write(
    balanceScope(page.config.network, DEMO_COMPLETE_ADDRESS),
    VERIFIED_L2_TOKEN,
    held,
  )
  const now = Date.now()
  for (const [position, phase] of deposits.entries()) {
    const startTime = now - (deposits.length - position) * 20 * MINUTE
    await sipaDeposits.adopt(deposit(phase, position, startTime, page.config.l1ChainId))
  }
}
