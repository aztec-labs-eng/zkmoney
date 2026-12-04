import { parseUnits, type Address, type Hex } from "viem"
import {
  deploymentOfTuples,
  VERIFIED_PROJECT,
  VERIFIED_ROLE,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple, OxideFeature } from "@obsidion/core/types"
import {
  balanceScope,
  WalletError,
  type Session,
  type SipaDepositEvent,
  type SipaDepositFields,
  type SipaOrigin,
  type SIPASweep,
  type VerifiedReadiness,
} from "@obsidion/front-core"
import { sipaPoolDeployment } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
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
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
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

type Deposit = "claimed" | "sweeping" | "pendingClaim" | "recoverable"

/** How far a verified address got: its authorization, then the broadcast that publishes it. */
type Readiness = Exclude<VerifiedReadiness["status"], "none">

interface Fixture {
  /** What the account holds of the bridge's token. */
  held: bigint
  /** Deposits to the verified table's addresses, newest last. */
  deposits: readonly Deposit[]
  /**
   * One more address that no deposit reached, `readiness` along its way and `deadline` ms away,
   * and `shown` once a view handed it out.
   */
  address?: { readiness: Readiness | undefined; deadline: number; shown?: true }
}

const FIXTURES = {
  empty: { held: 0n, deposits: [] },
  funded: { held: 250n * UNIT, deposits: ["claimed"] },
  arriving: { held: 250n * UNIT, deposits: ["claimed", "sweeping", "pendingClaim"] },
  overLimit: { held: 0n, deposits: ["recoverable"] },
  unauthorized: { held: 0n, deposits: [], address: { readiness: undefined, deadline: 5 * DAY } },
  authorizing: { held: 0n, deposits: [], address: { readiness: "authorizing", deadline: 5 * DAY } },
  publishing: { held: 0n, deposits: [], address: { readiness: "publishing", deadline: 5 * DAY } },
  ready: { held: 0n, deposits: [], address: { readiness: "ready", deadline: 5 * DAY } },
  expiring: { held: 0n, deposits: [], address: { readiness: "ready", deadline: 3 * HOUR } },
  shown: {
    held: 0n,
    deposits: [],
    address: { readiness: "ready", deadline: 5 * DAY, shown: true },
  },
} as const satisfies Record<string, Fixture>

type VerifiedFixture = keyof typeof FIXTURES

/**
 * `?verifiedFixture=<name>`, under a flow fixture: the manifest lists a verified bridge and its
 * `verified` feature, and the account holds `held` of the bridge's token after `deposits`. An
 * `address` fixture adds an address at one step of its authorization.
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

const AMOUNT = { claimed: "250", sweeping: "75", pendingClaim: "50", recoverable: "2000" } as const

const sipaAddress = (position: number) => l1(`a${position}`)

/** A verified address no funds have reached, as the wallet derives one into its pool. */
function derived(position: number, startTime: number, l1ChainId: number): SipaDepositFields {
  return {
    sipaAddress: sipaAddress(position),
    recipientL2Address: DEMO_L2_ADDRESS,
    messageSecret: field("0d"),
    recipientHash: field("0e"),
    recoveryAddress: "",
    origin: ORIGIN,
    l1ChainId,
    networkId: ROLLUP,
    amount: "0",
    tokenSymbol: "DAI",
    tokenAddress: DEMO_L1_TOKEN,
    tokenDecimals: 18,
    phase: "resolved",
    startTime,
    slot: {
      day: Math.floor(startTime / DAY),
      nonce: position,
      deployment: sipaPoolDeployment(TUPLE),
    },
    verified: { authorizations: [] },
  }
}

/** The authorization of `position`'s address, up to the step `readiness` names. */
function authorizing(position: number, readiness: Readiness, deadline: number): SipaDepositEvent[] {
  const auth = `verified-auth-${position}`
  const log = `verified-log-${position}`
  const steps: SipaDepositEvent[] = [
    {
      type: "verifiedAuthorizing",
      authorization: {
        operationId: auth,
        deadline: Math.floor(deadline / 1000),
        maxAmount: TUPLE.verification!.depositLimit,
      },
    },
    { type: "verifiedSettled", operationId: auth },
    { type: "verifiedBroadcasting", authorization: auth, witness: "log", operationId: log },
    { type: "verifiedSettled", operationId: log },
  ]
  return steps.slice(0, { authorizing: 1, publishing: 3, ready: 4 }[readiness])
}

/** What a pass reads of the funds `phase` has reached, then the claim that credits them. */
function funds(phase: Deposit, position: number, startTime: number): SipaDepositEvent[] {
  const amount = AMOUNT[phase]
  if (phase === "sweeping") return [{ type: "observed", fields: { phase, amount } }]
  if (phase === "recoverable")
    return [{ type: "observed", fields: { phase, amount, fee: DEMO_DEPOSIT_FEE.toString() } }]
  const inboxIndex = String(position + 1)
  const netAmount = parseUnits(amount, 18).toString()
  const fee = DEMO_DEPOSIT_FEE.toString()
  const sweepTxHash = TX_HASH as Hex
  const sweep: SIPASweep = {
    inboxIndex,
    sweepTxHash,
    portal: TUPLE.portal as Address,
    l2Token: VERIFIED_L2_TOKEN,
    tokenAddress: DEMO_L1_TOKEN,
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    fee,
    netAmount,
  }
  const observed: SipaDepositEvent = {
    type: "observed",
    fields: {
      phase: "pendingClaim",
      amount,
      inboxIndex,
      netAmount,
      fee,
      sweepTxHash,
      pendingSweeps: [
        {
          inboxIndex,
          amount: netAmount,
          messageKey: field("3f") as Hex,
          blockNumber: "100",
          sweepTxHash,
          portal: sweep.portal,
          fee,
        },
      ],
    },
  }
  return phase === "claimed"
    ? [observed, { type: "claimed", sweep, endTime: startTime + 5 * MINUTE }]
    : [observed]
}

/**
 * The balance `fixture` holds under the demo account, and the deposits and addresses that made it,
 * each written through the record's own events.
 */
export async function seedVerified(session: Session, name: VerifiedFixture): Promise<void> {
  const { balanceStore, page, sipaDeposits } = session
  if (!balanceStore)
    throw new WalletError("wallet.notReady", "the verified fixture seeds an account")
  const { held, deposits, address }: Fixture = FIXTURES[name]
  await balanceStore.write(
    balanceScope(page.config.network, DEMO_COMPLETE_ADDRESS),
    VERIFIED_L2_TOKEN,
    held,
  )
  const now = page.now()
  const seed = async (position: number, startTime: number, events: SipaDepositEvent[]) => {
    await sipaDeposits.apply(sipaAddress(position), {
      type: "derived",
      fields: derived(position, startTime, page.config.l1ChainId),
    })
    for (const event of events) await sipaDeposits.apply(sipaAddress(position), event)
  }
  for (const [position, phase] of deposits.entries()) {
    const startTime = now - (deposits.length - position) * 20 * MINUTE
    await seed(position, startTime, [
      ...authorizing(position, "ready", now + 5 * DAY),
      ...funds(phase, position, startTime),
    ])
  }
  if (!address) return
  await seed(
    deposits.length,
    now - 20 * MINUTE,
    address.readiness
      ? authorizing(deposits.length, address.readiness, now + address.deadline)
      : [],
  )
  if (address.shown) await sipaDeposits.handOut([sipaAddress(deposits.length)], now)
}
