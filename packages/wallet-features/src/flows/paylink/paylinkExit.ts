import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { formatUnits, type Address } from "viem"
import {
  RAIL_VOUCHER,
  decodePaylinkInline,
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  type AddressScreener,
  bestEffort,
  type Chain,
  chainOf,
  type ChainSession,
  owePaylinkClaim,
  paylinkIdentity,
  type Page,
  reportPaylinkClaims,
  type Session,
  withdrawalExecutorFee,
  withdrawalRecipients,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { OperationHandle } from "../../operations/operations"
import { paylinkTuple, readPaylinkSource, type PaylinkSourcePage } from "./paylinkSource"
import { linkIdentity } from "./linkIdentity"
import { flowCancelled } from "../../operations/flowCancelled"
import { runLinkBurn } from "./linkBurn"
import { historicTeeSigner } from "../migration/historicTokenContext"
import { assertWithinWithdrawalLimit } from "../../limits/withdrawalLimit"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import {
  burnCharges,
  burnPayout,
  currentDeployment,
  planPayoutLeg,
  splitLeg,
  stablecoinRecordFields,
  runBurn,
  type BurnSession,
  payoutOptions,
  withdrawalOptions,
  type SwapCommit,
  type PlannedLeg,
  type WithdrawChain,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import { planBridgeLeg, type BridgeOutChoice } from "../withdraw/bridgeOut"
import type { BridgeOutReads } from "../withdraw/bridgeOutQuote"

export interface PaylinkExitDeps {
  rollupAddress?: string
  session: ChainSession &
    BurnSession &
    Pick<Session, "owedClaims"> & { page: PaylinkSourcePage & { chain: BridgeOutReads } }
}

async function voucherDeps(session: PaylinkExitDeps["session"], fragment: string) {
  const chain = await chainOf(session)
  const source = await readPaylinkSource(chain, fragment, session.page)
  const { sponsor } = await session.page.sponsors.rail(chain, RAIL_VOUCHER, { tuple: source.tuple })
  return { ...chain, sponsor, ...source }
}

export async function linkVoucherUses(
  session: { page: PaylinkSourcePage & Pick<Page, "sponsors"> },
  chain: Chain,
  fragment: string,
  tokenAddress?: string,
): Promise<number> {
  const params = decodePaylinkInline(fragment)
  const tuple = tokenAddress
    ? await paylinkTuple(session.page, tokenAddress)
    : (await readPaylinkSource(chain, fragment, session.page)).tuple
  const { sponsor } = await session.page.sponsors.rail(chain, RAIL_VOUCHER, { tuple })
  return paylinkVoucherUses({ ...chain, sponsor }, params)
}

export function linkWithdrawalIdentity(fragment: string) {
  return { id: linkIdentity(fragment) }
}

export function cashOutNet(
  amountAtomic: bigint,
  withdrawalFee: bigint,
  relayerTip: bigint,
): bigint {
  const net = amountAtomic - withdrawalFee - relayerTip
  return net > 0n ? net : 0n
}

export const cashOutSummary = (chain = "Ethereum") => `Paylink to ${chain}`

export function cashOutLink(
  deps: PaylinkExitDeps & { screener: AddressScreener },
  fragment: string,
  recipient: Address,
  onStage?: (stage: WithdrawStage) => void,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  bridge?: BridgeOutChoice,
): Promise<WithdrawalRecord> {
  return runLinkBurn(
    deps.session,
    flowCancelled(deps.session.page.platform),
    fragment,
    cashOutSummary(bridge?.chain.name),
    (op) => cashOutLinkFlow(op, deps, fragment, recipient, onStage, receiveAsset, quote, bridge),
  )
}

async function planCashOutSwap(
  session: ChainSession & {
    page: PaylinkSourcePage & {
      chain: Pick<WithdrawChain, "oxideTuple" | "withdrawalExecutorAt" | "multiStepExecutor">
    }
  },
  fragment: string,
  amount: bigint,
  recipient: Address,
  receiveAsset: WithdrawalReceiveAsset,
  quote?: SwapCommit,
): Promise<PlannedLeg | undefined> {
  const chain = await chainOf(session)
  const reads = session.page.chain
  const { params, note, tuple } = await readPaylinkSource(chain, fragment, session.page)
  if (note.amount !== amount) throw new WalletError("paylink.balanceChanged")
  const recoverer = { account: recipient, secret: params.secret }
  return planPayoutLeg(reads, async () => recoverer, receiveAsset, recipient, amount, quote, tuple)
}

async function cashOutLinkFlow(
  op: OperationHandle,
  deps: PaylinkExitDeps & { screener: AddressScreener },
  fragment: string,
  recipient: Address,
  onStage?: (stage: WithdrawStage) => void,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  bridge?: BridgeOutChoice,
): Promise<WithdrawalRecord> {
  onStage?.("building")

  const verdict = await deps.screener.screen(recipient, bridge?.chain.chainId)
  if (!verdict.compliant) {
    const reason = verdict.reason?.message
    throw reason
      ? new WalletError("withdraw.addressRefused", reason, { data: { reason } })
      : new WalletError("withdraw.addressBlocked")
  }

  const { params, note, tuple, ...voucher } = await voucherDeps(deps.session, fragment)
  const { amount } = note
  const decimals = tokenDecimalsForNetwork(deps.session.page.config.network)
  assertWithinWithdrawalLimit(
    amount,
    await deps.session.page.chain.txAmountCap(tuple.portal as Address).read(),
    "link",
    decimals,
  )
  const tokenAddress = note.tokenAddress
  const [signer, token] = await Promise.all([
    historicTeeSigner(deps.session.page.chain, tuple),
    deps.session.page.chain.tokenImmutablesOf(tuple.l2Token).read(),
  ])
  const bridgeLeg =
    bridge &&
    (await planBridgeLeg(deps.session.page, tuple, {
      ...bridge,
      from: AztecAddress.ZERO,
      amount,
      recipient,
      recoverer: { account: recipient, secret: params.secret },
    }))
  const {
    stablecoin,
    options,
    record: legRecord,
  } = splitLeg(
    bridgeLeg
      ? undefined
      : await planCashOutSwap(deps.session, fragment, amount, recipient, receiveAsset, quote),
  )
  const routed = bridgeLeg ?? (options && { options, record: legRecord ?? {} })
  const payout = burnPayout({ ...routed?.options })
  const { withdrawalFee, relayerTip } = burnCharges(
    routed,
    await withdrawalExecutorFee(deps.session.page.chain, tuple, payout),
  )
  const fee = withdrawalFee + relayerTip
  if (amount <= fee) throw new WalletError("paylink.belowWithdrawalFee", `${amount} <= ${fee}`)
  const l1 = deps.session.page.chain.l1Client()
  const withdrawal = routed
    ? { ...withdrawalOptions(l1, tuple), ...routed.options }
    : payoutOptions(l1, tuple, stablecoin)

  const net = formatUnits(cashOutNet(amount, withdrawalFee, relayerTip), decimals)
  op.describe(`$${net} to ${bridge?.chain.name ?? "Ethereum"}`)
  const paylinkId = paylinkIdentity(params)
  if (deps.rollupAddress) {
    await owePaylinkClaim(deps.session.page, deps.session.owedClaims, paylinkId, {
      rollupAddress: deps.rollupAddress,
      secret: params.secret,
      flavor: "direct",
      amount,
      decimals,
    })
  }
  const { record, result } = await runBurn({
    op,
    session: deps.session,
    record: {
      recipient,
      recipientProvenance: "saved-recipient",
      source: "paylink",
      paylinkId,
      amount: formatUnits(cashOutNet(amount, withdrawalFee, relayerTip), token.decimals),
      rawAmount: amount.toString(),
      relayerTip: relayerTip.toString(),
      ...(withdrawalFee ? { withdrawalFee: withdrawalFee.toString() } : {}),
      tokenSymbol: token.symbol,
      tokenDecimals: token.decimals,
      phase: "submitting",
      startTime: deps.session.page.now(),
      deployment: await currentDeployment(tuple, payout),
      ...(routed ? routed.record : stablecoinRecordFields(stablecoin)),
    },
    burn: (seeded, onTxHash) => {
      onStage?.("proving")
      return exitPaylinkWithVoucher({
        ...voucher,
        params,
        tokenAddress,
        signer,
        l1Recipient: EthAddress.fromString(withdrawalRecipients(seeded).release),
        withdrawal,
        operationId: op.operationId,
        onTxHash,
      })
    },
    minedFigures: async (exit) => ({
      amount: exit.amount.toString(),
      relayerTip: relayerTip.toString(),
    }),
  })
  if (result) onStage?.("submitting")
  void bestEffort(
    "unknown",
    deps.session.withdrawals
      .all()
      .then((burns) => reportPaylinkClaims(deps.session.page, burns, deps.session.owedClaims)),
  )
  return record
}
