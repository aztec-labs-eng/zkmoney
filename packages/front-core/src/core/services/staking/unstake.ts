import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  QUEUE_NONCE_KEY,
  UNSTAKE_NONCE_KEY,
  assetsToDai,
  finishMaxTip,
  quoteLegTip,
  quoteSkyReleaseTip,
  readFpcFundingCut,
  readFreeAssets,
  readStakeEscrowSettings,
  readUserOpNonce,
  signStakingUserOp,
  unstakeCalls,
  type PackedUserOperation,
  type UnstakeDeployment,
} from "@obsidion/sdk"
import type { WithdrawalOptions } from "@obsidion/sdk"
import { WithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { buildPaidCallOnWithdraw } from "@oxide/experiments/stake/withdraw_escrow.js"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import {
  finishEscrowArgs,
  paidCallEscrowArgs,
  predictStakeEscrowAddressLocally,
  unstakeEscrowArgs,
  type StakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { EthAddress } from "@aztec/foundation/eth-address"
import { erc4626Abi, type Address, type Hex, type PrivateKeyAccount, type PublicClient } from "viem"
import { deriveUnstakeSalts, type FieldLike } from "../../../oxide/oxideAccountKeys"
import { tupleField } from "../savings/savingsMoveQuote"
import type { StakeBroadcaster } from "./stakeBuild"
import type {
  StoredEscrowArgs,
  UnstakeLeg,
  UnstakeQuote,
  UnstakeRecord,
  UnstakeTrancheQuote,
} from "./unstakeTypes"

/** Slippage the now part accepts against the price oracle's recent price. */
export const UNSTAKE_SLIPPAGE_BPS = 200n
/** The bridge's per-transaction cap, in DAI. */
export const BRIDGE_TX_CAP = 2_583n * 10n ** 18n
/** The most one escrow deposits: four bridge transactions. */
export const UNSTAKE_LEG_CAP = 4n * BRIDGE_TX_CAP
/** What a paid call's burn leaves above its tip; at most the bridge's cut, so the escrow gives it to the relayer. */
const PAID_CALL_DUST = 10n ** 16n
const BPS = 10_000n
const ONE = 10n ** 18n

/** The now part is more than one unstake moves at once; `maxShares` is the most it can be. */
export class UnstakeTooLargeError extends Error {
  constructor(readonly maxShares: bigint, readonly maxDai: bigint) {
    super("This is more than one unstake can move at once")
  }
}

/** The fees are more than the amount. */
export class UnstakeFeeError extends Error {
  constructor(readonly fee: bigint) {
    super("The amount does not cover the unstake's fees")
  }
}

export function hasUnstakeStack(tuple: OxideEnvTuple): boolean {
  return Boolean(
    tuple.stakeEscrowFactory && tuple.stakeVault && tuple.stakeExitQueue && tuple.accountFactory,
  )
}

export function unstakeDeployment(tuple: OxideEnvTuple): UnstakeDeployment {
  return {
    stakeEscrowFactory: tupleField(tuple, "stakeEscrowFactory"),
    stakeVault: tupleField(tuple, "stakeVault"),
    operationExecutor: tupleField(tuple, "operationExecutor"),
    dai: tupleField(tuple, "token"),
    accountFactory: tupleField(tuple, "accountFactory"),
    stakeExitQueue: tupleField(tuple, "stakeExitQueue"),
    ...(tuple.stakeRuleAllocator ? { ruleAllocator: tuple.stakeRuleAllocator as Address } : {}),
  }
}

/**
 * Splits `shares` into the part the vault's free AZTEC pays now and parts that wait in the queue, each at most one
 * escrow's deposit cap. A now part above the cap is refused: the user unstakes it in two goes.
 */
export function planUnstake(params: {
  shares: bigint
  assets: bigint
  free: bigint
  /** DAI one AZTEC sells for at the price oracle. */
  daiPerAsset: bigint
}): { nowShares: bigint; nowAssets: bigint; trancheShares: bigint[] } {
  const { shares, assets, free, daiPerAsset } = params
  if (shares === 0n || assets === 0n) return { nowShares: 0n, nowAssets: 0n, trancheShares: [] }
  const capAssets = daiPerAsset === 0n ? assets : (UNSTAKE_LEG_CAP * ONE) / daiPerAsset
  const sharesFor = (a: bigint) => (shares * a) / assets
  if (assets <= free) {
    if (assets > capAssets) throw new UnstakeTooLargeError(sharesFor(capAssets), UNSTAKE_LEG_CAP)
    return { nowShares: shares, nowAssets: assets, trancheShares: [] }
  }
  const nowAssets = free < capAssets ? free : capAssets
  const nowShares = sharesFor(nowAssets)
  const trancheShares: bigint[] = []
  const capShares = sharesFor(capAssets)
  for (let left = shares - nowShares; left > 0n; ) {
    const part = left > capShares ? capShares : left
    trancheShares.push(part)
    left -= part
  }
  return { nowShares, nowAssets: nowShares === 0n ? 0n : nowAssets, trancheShares }
}

export interface UnstakeDeps {
  client: PublicClient
  tuple: OxideEnvTuple
  stakingAccount: Address
  bootstrap: PrivateKeyAccount
  masterSecret: FieldLike
  /** The private account the DAI comes back to. */
  recipient: AztecAddress
  /** Signs the escrows' recovery: the staking account's bootstrap EOA. */
  recoveryAccount: Address
  cutOf?: (portal: Address) => Promise<bigint>
}

/** One escrow's args with the salts it was built from. */
interface PlannedLeg {
  kind: UnstakeLeg["kind"]
  args: StakeEscrowArgs
  escrow: Address
  shares: bigint
  assets: bigint
  quotedDai: bigint
  fee: bigint
  feeIsCap?: boolean
}

/** A priced unstake, ready to send: the UserOp is signed against the leg that runs now. */
export interface PreparedUnstake {
  quote: UnstakeQuote
  legs: PlannedLeg[]
  /** The leg the UserOp binds to: the now part, or the paid call. */
  leg: PlannedLeg
  op: PackedUserOperation
  nonceKey: bigint
}

const randomNonce = (): Hex => Fr.random().toString() as Hex

async function escrowSalts(deps: UnstakeDeps, nonce: Hex) {
  const salts = deriveUnstakeSalts(deps.masterSecret, nonce)
  const recipientCommitment = (
    await computeRecipientCommitment(salts.recipient, deps.recipient)
  ).toString() as Hex
  const recoveryCommitment = deriveRecoveryCommitment(
    salts.recovery,
    EthAddress.fromString(deps.recoveryAccount),
  ).toString() as Hex
  return { recipientCommitment, recoveryCommitment }
}

/**
 * Prices an unstake of `shares` the way it settles, and signs the UserOp that runs it. A quote and a send both call
 * it; a send compares the result with what the user confirmed.
 */
export async function prepareUnstake(deps: UnstakeDeps, shares: bigint): Promise<PreparedUnstake> {
  const { client, tuple } = deps
  const deployment = unstakeDeployment(tuple)
  const factory = deployment.stakeEscrowFactory
  const [settings, free, assets, ethUsdFeed] = await Promise.all([
    readStakeEscrowSettings(client, factory),
    readFreeAssets(client, deployment),
    client.readContract({
      address: deployment.stakeVault,
      abi: erc4626Abi,
      functionName: "previewRedeem",
      args: [shares],
    }),
    client.readContract({
      address: tupleField(tuple, "withdrawalSubsidy"),
      abi: WithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
  ])
  const daiPerAsset = await assetsToDai(client, settings.priceOracle, ONE)
  const plan = planUnstake({ shares, assets, free, daiPerAsset })
  const maxTip = await finishMaxTip(client, settings)

  const tranches: PlannedLeg[] = []
  const trancheQuotes: UnstakeTrancheQuote[] = []
  for (const trancheShares of plan.trancheShares) {
    const trancheAssets = (assets * trancheShares) / shares
    const daiToday = (trancheAssets * daiPerAsset) / ONE
    const nonce = randomNonce()
    const args = finishEscrowArgs({ ...(await escrowSalts(deps, nonce)), maxTip, nonce })
    tranches.push({
      kind: "finish",
      args,
      escrow: predictStakeEscrowAddressLocally(factory, args),
      shares: trancheShares,
      assets: trancheAssets,
      quotedDai: daiToday,
      fee: 0n,
      feeIsCap: true,
    })
    trancheQuotes.push({ shares: trancheShares, assets: trancheAssets, daiToday })
  }
  const queued = tranches.map((t) => ({ shares: t.shares, finish: t.args }))

  const nonceKey = plan.nowShares > 0n ? UNSTAKE_NONCE_KEY : QUEUE_NONCE_KEY
  const opNonce = await readUserOpNonce(client, deps.stakingAccount, nonceKey)
  const legNonce = randomNonce()
  const legSalts = await escrowSalts(deps, legNonce)
  const reference = (plan.nowAssets * daiPerAsset) / ONE
  const minFor = (tip: bigint) => {
    const min = (reference * (BPS - UNSTAKE_SLIPPAGE_BPS)) / BPS
    return min > tip ? min - tip : 0n
  }
  const argsFor = (tip: bigint): StakeEscrowArgs =>
    plan.nowShares > 0n
      ? unstakeEscrowArgs({
          receiver: deps.stakingAccount,
          ...legSalts,
          minDai: minFor(tip),
          relayerTip: tip,
          nonce: legNonce,
        })
      : paidCallEscrowArgs({
          receiver: deps.stakingAccount,
          ...legSalts,
          relayerTip: tip,
          nonce: legNonce,
        })
  const signFor = (args: StakeEscrowArgs) =>
    signStakingUserOp(client, {
      account: deps.stakingAccount,
      accountFactory: deployment.accountFactory,
      bootstrap: deps.bootstrap,
      calls: unstakeCalls(deployment, {
        leg: predictStakeEscrowAddressLocally(factory, args),
        nowShares: plan.nowShares,
        tranches: queued,
      }),
      nonceKey,
      nonce: opNonce,
    })

  let paid: UnstakeQuote["paid"]
  let tip: bigint
  if (plan.nowShares > 0n) {
    tip = (await quoteLegTip(client, { ...deployment, ethUsdFeed }, { argsFor, signFor }))
      .relayerTip
  } else {
    const cutOf = deps.cutOf ?? ((portal: Address) => readFpcFundingCut(client, portal))
    const [sourceCut, release] = await Promise.all([
      cutOf(tupleField(tuple, "portal")),
      quoteSkyReleaseTip(client, tupleField(tuple, "withdrawalSubsidy"), SkyRoute.Stake),
    ])
    const funding = (
      await quoteLegTip(
        client,
        { ...deployment, ethUsdFeed },
        { argsFor, signFor, paidFunding: ONE },
      )
    ).relayerTip
    tip = funding
    paid = {
      amount: sourceCut + release.relayerTip + funding + PAID_CALL_DUST,
      sourceCut,
      releaseTip: release.relayerTip,
    }
  }
  const legArgs = argsFor(tip)
  const op = await signFor(legArgs)
  const legKind: UnstakeLeg["kind"] = plan.nowShares > 0n ? "now" : "paid"
  const chunksOf = (dai: bigint) => (dai === 0n ? 0n : (dai + BRIDGE_TX_CAP - 1n) / BRIDGE_TX_CAP)
  const chunks = chunksOf(reference)
  const cut = await (deps.cutOf ?? ((portal: Address) => readFpcFundingCut(client, portal)))(
    tupleField(tuple, "portal"),
  )
  const nowDai = plan.nowShares > 0n ? reference - tip - cut * chunks : 0n
  if (plan.nowShares > 0n && nowDai <= 0n) throw new UnstakeFeeError(tip + cut * chunks)
  const leg: PlannedLeg = {
    kind: legKind,
    args: legArgs,
    escrow: predictStakeEscrowAddressLocally(factory, legArgs),
    shares: plan.nowShares,
    assets: plan.nowAssets,
    quotedDai: plan.nowShares > 0n ? reference : 0n,
    fee: paid ? paid.amount : tip + cut * chunks,
  }
  for (const tranche of tranches) tranche.fee = maxTip + cut * chunksOf(tranche.quotedDai)
  const quote: UnstakeQuote = {
    shares,
    assets,
    nowShares: plan.nowShares,
    nowAssets: plan.nowAssets,
    nowDai: nowDai > 0n ? nowDai : 0n,
    minNowDai: plan.nowShares > 0n ? legArgs.minOut : 0n,
    tranches: trancheQuotes,
    laterDaiToday: trancheQuotes.reduce((sum, t) => sum + t.daiToday, 0n),
    finishMaxTip: maxTip,
    legTip: tip,
    ...(paid ? { paid } : {}),
    fee: paid ? paid.amount : tip + cut * chunks,
    free,
  }
  return { quote, legs: [leg, ...tranches], leg, op, nonceKey }
}

const storeArgs = (args: StakeEscrowArgs): StoredEscrowArgs => ({
  ...args,
  minOut: args.minOut.toString(),
  relayerTip: args.relayerTip.toString(),
})

export const loadArgs = (args: StoredEscrowArgs): StakeEscrowArgs => ({
  ...args,
  minOut: BigInt(args.minOut),
  relayerTip: BigInt(args.relayerTip),
})

/** The record a prepared unstake starts with, before its transaction goes out. */
export function unstakeRecordOf(
  prepared: PreparedUnstake,
  params: { id: string; stakingAccount: Address; factory: Address; scanFrom: bigint; now?: number },
): UnstakeRecord {
  return {
    id: params.id,
    startTime: params.now ?? Date.now(),
    stakingAccount: params.stakingAccount,
    factory: params.factory,
    phase: "sending",
    userOp: { key: prepared.nonceKey.toString(), nonce: prepared.op.nonce.toString() },
    legs: prepared.legs.map((leg) => ({
      kind: leg.kind,
      escrow: leg.escrow,
      args: storeArgs(leg.args),
      shares: leg.shares.toString(),
      assets: leg.assets.toString(),
      quotedDai: leg.quotedDai.toString(),
      fee: leg.fee.toString(),
      ...(leg.feeIsCap ? { feeIsCap: true } : {}),
      deposits: [],
      scanFrom: params.scanFrom.toString(),
    })),
  }
}

/** The burn of private DAI into the paid-call escrow that runs a prepared unstake's UserOp. */
export function buildPaidCallBurn(
  deps: {
    broadcaster: StakeBroadcaster
    tuple: OxideEnvTuple
    masterSecret: FieldLike
    from: AztecAddress
    stakingAccount: Address
    recoveryAccount: Address
  },
  prepared: PreparedUnstake,
): { escrow: Address; escrowOptions: NonNullable<WithdrawalOptions["escrow"]> } {
  const paid = prepared.quote.paid
  if (!paid) throw new Error("This unstake runs without a paid call")
  const { args } = prepared.leg
  const built = buildPaidCallOnWithdraw({
    broadcaster: deps.broadcaster,
    stakeEscrowFactory: EthAddress.fromString(tupleField(deps.tuple, "stakeEscrowFactory")),
    dai: EthAddress.fromString(tupleField(deps.tuple, "token")),
    from: deps.from,
    plainWithdrawalExecutor: EthAddress.fromString(
      tupleField(deps.tuple, "plainWithdrawalExecutor"),
    ),
    amount: paid.amount,
    withdrawalRelayerTip: paid.releaseTip,
    proverTip: 0n,
    fpcFundingCut: paid.sourceCut,
    receiver: EthAddress.fromString(deps.stakingAccount),
    recipientCommitment: args.recipientCommitment,
    recoveryAccount: EthAddress.fromString(deps.recoveryAccount),
    relayerTip: prepared.quote.legTip,
    nonce: args.nonce,
    recoverySalt: deriveUnstakeSalts(deps.masterSecret, args.nonce).recovery,
    userOp: prepared.op,
  })
  if (built.escrow.toString().toLowerCase() !== prepared.leg.escrow.toLowerCase()) {
    throw new Error("The paid call's escrow differs from the one its UserOp binds to")
  }
  if (built.operation.kind !== "withdraw") throw new Error("The paid call built no withdrawal")
  return {
    escrow: prepared.leg.escrow,
    escrowOptions: {
      escrow: built.escrow,
      userPayload: built.operation.userPayload,
      l1Operation: built.l1Operation,
    },
  }
}
