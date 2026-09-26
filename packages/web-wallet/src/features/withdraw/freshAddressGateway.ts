/**
 * The fresh-address withdrawal: two sponsored burns to one pasted L1 address, sharing a group id.
 * The gas leg (ETH) goes first, so the address can spend without anyone funding it; the funds leg
 * (the picked swap output) starts only once the gas burn is mined, or PXE could select the same
 * notes twice. Each leg
 * is its own operation, proof and signature, run through the existing `runBurn`; the group id sits
 * on both records and in both burns' meta, so a rescan pairs the legs again.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple, WithdrawalGroupLeg } from "@obsidion/core/types"
import { nextOperationId, type WithdrawalOptions } from "@obsidion/sdk"
import {
  withdrawalRecipients,
  type WithdrawalDeployment,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { Address, Hex } from "viem"
import { formatUnits, parseUnits } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { runOperation, type OperationHandle } from "../operations/operations"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import type { FreshFundsAsset, WithdrawalReceiveAsset } from "./withdrawAssets"
import {
  currentDeployment,
  getWithdrawalStore,
  ownSwapRecoverer,
  planSwapLeg,
  runBurn,
  swapRecordFields,
  withdrawalOptions,
  type SwapCommit,
  type SwapLeg,
  type SwapRecoverer,
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"

export type FreshLeg = WithdrawalGroupLeg

/** What one leg's confirmed quote commits to: the escrow tip, the estimate the record keeps, and the route's floor. */
export interface FreshLegQuote extends SwapCommit {
  floorAtomic: bigint
}

export interface FreshWithdrawalInput {
  recipient: Address
  recipientAlias?: string
  /** What the recipient should receive, display units of the wallet asset: the funds and the gas share. */
  fundsDisplay: string
  gasDisplay: string
  /** What the funds leg lands; the gas leg always lands ETH. */
  fundsAsset: FreshFundsAsset
  quotes: { funds: FreshLegQuote; gas: FreshLegQuote }
}

export interface FreshWithdrawStage {
  leg: FreshLeg
  index: 1 | 2
  stage: WithdrawStage
}

export interface FreshWithdrawalResult {
  groupId: Hex
  gas?: WithdrawalRecord
  /** Absent when the funds leg was not sent: the gas leg was left to chain without a receipt. */
  funds?: WithdrawalRecord
}

const LEG_INDEX: Record<FreshLeg, 1 | 2> = { gas: 1, funds: 2 }

/** 16 random bytes as 0x-hex: what both legs' records and burn meta carry. */
export function newWithdrawalGroupId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

/** What a leg burns: the amount the recipient should receive plus the route's floor on top. */
export function freshLegBurnAmount(display: string, floorAtomic: bigint): bigint {
  return parseUnits(display, DEFAULT_DECIMALS) + floorAtomic
}

/**
 * Both legs, the gas leg first and the funds leg once the gas burn is mined. A gas leg left to
 * chain ends the flow with `funds` absent; a gas leg that throws never starts the funds leg; a
 * funds leg that throws propagates with the gas leg already recorded.
 */
export async function submitFreshAddressWithdrawal(
  deps: WithdrawDeps,
  input: FreshWithdrawalInput,
  onStage: (stage: FreshWithdrawStage) => void,
): Promise<FreshWithdrawalResult> {
  const groupId = newWithdrawalGroupId()
  const gas = await runOperation(legOperation(input, "gas"), async (op) => {
    onStage({ leg: "gas", index: 1, stage: "building" })
    const ctx = await freshContext(deps, input.recipient)
    const recoverer = await ownSwapRecoverer(ctx.tuple)
    // Both escrows are planned before anything persists, so a bad manifest or a locked wallet
    // aborts with no record and never strands a mined gas leg without its funds leg.
    const swaps = {
      gas: await planFreshLeg(deps, ctx, input, "gas", recoverer),
      funds: await planFreshLeg(deps, ctx, input, "funds", recoverer),
    }
    const leg = await runFreshLeg(op, deps, ctx, input, groupId, "gas", swaps.gas, onStage)
    return { ...leg, ctx, swaps }
  })
  if (!gas.mined) return { groupId, gas: gas.record }

  const funds = await runOperation(legOperation(input, "funds"), async (op) => {
    onStage({ leg: "funds", index: 2, stage: "building" })
    // The gas leg may have minted this rail's subscription; a batch carrying the subscribe leg
    // again replays its nullifier and the node rejects it, so the sponsor is read afresh.
    const ctx = { ...gas.ctx, sponsor: await claimSponsorContext(deps, RAIL_REGISTERED) }
    return runFreshLeg(op, deps, ctx, input, groupId, "funds", gas.swaps.funds, onStage)
  })
  return { groupId, gas: gas.record, funds: funds.record }
}

/**
 * The funds leg alone, under an existing group whose gas leg went out: the "Send remaining funds"
 * path. Refuses when the store already holds a funds leg for the group that is not `failed`.
 */
export async function resumeFreshAddressFunds(
  deps: WithdrawDeps,
  input: FreshWithdrawalInput & { groupId: Hex },
  onStage: (stage: FreshWithdrawStage) => void,
): Promise<FreshWithdrawalResult> {
  const { groupId } = input
  const store = getWithdrawalStore()
  await store.load()
  const live = store
    .list()
    .find((r) => r.groupId === groupId && r.groupLeg === "funds" && r.phase !== "failed")
  if (live) throw new Error("The funds withdrawal for this address is already on its way.")

  const funds = await runOperation(legOperation(input, "funds"), async (op) => {
    onStage({ leg: "funds", index: 2, stage: "building" })
    const ctx = await freshContext(deps, input.recipient)
    const swap = await planFreshLeg(deps, ctx, input, "funds", await ownSwapRecoverer(ctx.tuple))
    return runFreshLeg(op, deps, ctx, input, groupId, "funds", swap, onStage)
  })
  return { groupId, funds: funds.record }
}

function legDisplay(input: FreshWithdrawalInput, leg: FreshLeg): string {
  return leg === "gas" ? input.gasDisplay : input.fundsDisplay
}

function legAsset(input: FreshWithdrawalInput, leg: FreshLeg): WithdrawalReceiveAsset {
  return leg === "gas" ? "ETH" : input.fundsAsset
}

function legOperation(input: FreshWithdrawalInput, leg: FreshLeg) {
  const to = input.recipientAlias?.trim() || "Ethereum"
  return {
    operationId: nextOperationId("withdraw"),
    flow: "withdraw" as const,
    summary: `$${legDisplay(input, leg)} to ${to} (${LEG_INDEX[leg]} of 2)`,
  }
}

/** What both legs share, read once before either record exists. */
interface FreshContext {
  tokenSymbol: string
  sponsor: Awaited<ReturnType<typeof claimSponsorContext>>
  tuple: OxideEnvTuple
  fpcFundingCut: bigint
  deployment: WithdrawalDeployment | undefined
}

async function freshContext(deps: WithdrawDeps, recipient: Address): Promise<FreshContext> {
  // Re-screen at the commit point, before any record or burn exists: oxide's relayer enforces the
  // same policy at batching time, where a blocked recipient means a burned-but-never-finalized
  // withdrawal. A screener throw (verdict unknown) also aborts. Both burns pay counterfactual
  // escrows, so this screen on the pasted address is the only meaningful one.
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) {
    throw new Error(verdict.reason?.message ?? "This address can't receive withdrawals")
  }
  const token = await deps.tokenService.fetchTokenInformation()
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  const tuple = await getOxideTuple(getConfig())
  const fpcFundingCut = await currentFpcFundingCut()
  const deployment = await currentDeployment(tuple)
  return { tokenSymbol: token.symbol, sponsor, tuple, fpcFundingCut, deployment }
}

async function planFreshLeg(
  deps: WithdrawDeps,
  ctx: FreshContext,
  input: FreshWithdrawalInput,
  leg: FreshLeg,
  recoverer: SwapRecoverer,
): Promise<SwapLeg> {
  const quote = input.quotes[leg]
  const swap = await planSwapLeg(
    deps.wallet,
    legAsset(input, leg),
    input.recipient,
    freshLegBurnAmount(legDisplay(input, leg), quote.floorAtomic),
    quote,
    recoverer,
    ctx.tuple,
  )
  if (!swap) throw new Error(`The ${leg} leg has no swap route`)
  return swap
}

/** One leg's burn: the portal read, the record, the burn, then the sponsor bookkeeping once mined. */
async function runFreshLeg(
  op: OperationHandle,
  deps: WithdrawDeps,
  ctx: FreshContext,
  input: FreshWithdrawalInput,
  groupId: Hex,
  leg: FreshLeg,
  swap: SwapLeg,
  onStage: (stage: FreshWithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  const index = LEG_INDEX[leg]
  const stage = (s: WithdrawStage) => onStage({ leg, index, stage: s })
  const quote = input.quotes[leg]
  const burnAmount = freshLegBurnAmount(legDisplay(input, leg), quote.floorAtomic)
  const withdrawal: WithdrawalOptions = {
    ...(await withdrawalOptions(ctx.tuple, swap)),
    group: { id: groupId, leg },
  }

  const { record, result } = await runBurn({
    op,
    wallet: deps.wallet,
    record: {
      recipient: input.recipient,
      recipientProvenance: "saved-recipient",
      recipientAlias: input.recipientAlias?.trim() || undefined,
      amount: formatUnits(burnAmount, DEFAULT_DECIMALS),
      rawAmount: burnAmount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      fpcFundingCut: ctx.fpcFundingCut.toString(),
      tokenSymbol: ctx.tokenSymbol,
      phase: "submitting",
      startTime: Date.now(),
      deployment: ctx.deployment,
      groupId,
      groupLeg: leg,
      ...swapRecordFields(swap, quote),
    },
    burn: (seeded) => {
      stage("proving")
      // Off the persisted record, so what the burn pays can never drift from what was written.
      return deps.tokenService.exitToL1PrivateSponsored(
        EthAddress.fromString(withdrawalRecipients(seeded).release),
        seeded.rawAmount ?? burnAmount.toString(),
        ctx.sponsor,
        { operationId: op.operationId, userAccount: deps.account, useRawAmount: true, withdrawal },
      )
    },
    minedFigures: async (burned) => ({
      amount: burned.amount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    }),
  })
  if (!result) return { record, mined: false }
  stage("submitting")
  try {
    const { sponsor } = ctx
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
  } catch (err) {
    console.warn(`[freshAddressGateway] ${leg} leg mined; sponsor bookkeeping failed:`, err)
  }
  return { record, mined: true }
}
