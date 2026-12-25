// What a release paid, read off its L1 receipt by withdrawal ID. One receipt can hold several releases to one address,
// and a release can pay that address the relayer's tip too, so the receipt's total says nothing of one withdrawal.
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import {
  erc20Abi,
  getAddress,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem"
import { decodeWalletWithdrawalPayload } from "./plainWithdrawal.js"

/** What a withdrawal's request names of its payout, and the executor that runs it, which sets the order it pays in. */
export type PayoutTerms = {
  recipient: Address
  /** The token paid out: the portal's asset, unless the route converts it. */
  token: Address
  /** In the portal's asset. The finalizer picks who gets it, which can be `recipient`. */
  relayerTip: bigint
} & (
  | {
      executor: "plain"
      /**
       * The executor's `readExecutorSubsidy`, which pays whoever gets the tip. No request names it. Without it, a
       * release that also paid the recipient a subsidy reads as unknown.
       */
      subsidy?: Address
    }
  | { executor: "stablecoin" | "multiStep" }
)

/** Which release to read. */
export interface ReleaseKey {
  withdrawalId: Hex
  portal: Address
  /** The portal's `UNDERLYING`. */
  asset: Address
}

export type ReleaseOutcome =
  /** `amount` of the payout's token went to the recipient. */
  | { kind: "paid"; amount: bigint }
  /** The recovery account took the withdrawal back: `amount` of the portal's asset, before any conversion. */
  | { kind: "recovered"; beneficiary: Address; amount: bigint }
  /** The receipt is missing, holds no release of the withdrawal, or does not say which transfer is the payout. */
  | { kind: "unknown" }

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/**
 * The terms of a payout from a portal of `asset`: through the stablecoin executor where it names an `output`, else
 * through the plain one.
 */
export function directPayout(
  payout: Pick<PayoutTerms, "recipient" | "relayerTip"> & {
    output?: keyof typeof StablecoinWithdrawalRoute
  },
  asset: Address,
): PayoutTerms {
  const { recipient, relayerTip, output } = payout
  const tokens = {
    DAI: asset,
    USDC: getAddress(MAINNET_USDC.toString()),
    USDT: getAddress(MAINNET_USDT.toString()),
  }
  return {
    recipient,
    token: tokens[output ?? "DAI"],
    relayerTip,
    executor: output ? "stablecoin" : "plain",
  }
}

/**
 * The terms in the signed request of a withdrawal through the plain or the stablecoin executor, from a portal of
 * `asset`. Throws on another executor's payload, so a caller states a multi-step withdrawal's terms itself.
 */
export function requestedPayout(finalizationRequest: Hex, asset: Address): PayoutTerms {
  const { userPayload } = decodeFinalizationData(Buffer.from(finalizationRequest.slice(2), "hex"))
  const { recipient, relayerTip, stablecoin } = decodeWalletWithdrawalPayload(userPayload)
  const output =
    stablecoin &&
    (StablecoinWithdrawalRoute[stablecoin.route] as keyof typeof StablecoinWithdrawalRoute)
  return directPayout({ recipient: getAddress(recipient.toString()), relayerTip, output }, asset)
}

/**
 * What the release of `withdrawalId` did, from the receipt of the tx that ran it. The portal funds the executor, runs
 * it, then logs the release, and never runs two at once, so the transfers between those two logs are that release's.
 * ETH leaves no transfer, so a payout's gas share is not in `amount`.
 */
export function readReleaseOutcome(
  receipt: Pick<TransactionReceipt, "logs"> | undefined,
  { withdrawalId, portal, asset }: ReleaseKey,
  terms: PayoutTerms,
): ReleaseOutcome {
  const logs = receipt?.logs ?? []
  const releases = parseEventLogs({
    abi: OxidePortalAbi,
    eventName: "WithdrawalOrRefund",
    logs,
  }).filter((log) => isAddressEqual(log.address, portal))
  const at = releases.findIndex(
    ({ args }) => args.flow === WITHDRAWAL_FLOW && args.nullifier === withdrawalId,
  )
  const released = releases[at]
  if (!released) return { kind: "unknown" }
  const { executor, executionAmount } = released.args

  const previous = releases[at - 1]?.logIndex ?? -1
  const transfers = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs })
    .filter(({ logIndex }) => logIndex > previous && logIndex < released.logIndex)
    .map(({ address: token, logIndex, args }) => ({ token, logIndex, ...args }))
  const funding = only(
    transfers.filter(
      ({ token, from, to, value }) =>
        isAddressEqual(token, asset) &&
        isAddressEqual(from, portal) &&
        isAddressEqual(to, executor) &&
        value === executionAmount,
    ),
  )
  if (!funding) return { kind: "unknown" }

  // A recovery's payment is the last log before the release's own, and `Recovered` is the next one after it. That log
  // proves nothing alone: anyone can call the multi-step executor's `recover` with a portal of their own and log one for
  // any withdrawal. That executor charges no fee, so its recovery pays on the whole release.
  const last = transfers.find(
    ({ token, from, logIndex }) =>
      logIndex === released.logIndex - 1 &&
      isAddressEqual(token, asset) &&
      isAddressEqual(from, executor),
  )
  const recovered =
    last &&
    (terms.executor !== "multiStep" || last.value === executionAmount) &&
    parseEventLogs({
      abi: StablecoinWithdrawalExecutorAbi,
      eventName: "Recovered",
      logs,
      args: { withdrawalId, recipient: last.to },
    }).some(
      ({ address, logIndex, args }) =>
        isAddressEqual(address, executor) &&
        logIndex === released.logIndex + 1 &&
        args.amount === last.value,
    )
  if (recovered) return { kind: "recovered", beneficiary: last.to, amount: last.value }

  const paid = transfers.filter(
    ({ token, logIndex }) => logIndex > funding.logIndex && isAddressEqual(token, terms.token),
  )
  const payout = isAddressEqual(terms.token, asset)
    ? payoutInAsset(paid, terms, executor)
    : only(paid.filter(({ to }) => isAddressEqual(to, terms.recipient)))
  return payout ? { kind: "paid", amount: payout.value } : { kind: "unknown" }
}

/**
 * The payout among a release's transfers of the portal's asset, which also pay the tip, the protocol fee and the gas
 * subsidy, each perhaps to the recipient. The executor's order tells them apart: the multi-step one pays the tip first
 * and charges no fee, and the others pay the fee first, if they charge one, then the payout, then the tip.
 */
function payoutInAsset<T extends { from: Address; to: Address; value: bigint }>(
  transfers: readonly T[],
  terms: PayoutTerms,
  executor: Address,
): T | undefined {
  const { recipient, relayerTip } = terms
  const multiStep = terms.executor === "multiStep"
  const sent = transfers.filter(({ from }) => isAddressEqual(from, executor))
  const tip = relayerTip > 0n ? sent.at(multiStep ? 0 : -1) : undefined
  if (relayerTip > 0n && tip?.value !== relayerTip) return undefined
  const untipped = sent.filter((transfer) => transfer !== tip)
  const fee = !multiStep && untipped.length > 1 ? untipped[0] : undefined
  const subsidy = terms.executor === "plain" ? terms.subsidy : undefined
  const isSubsidy = ({ from, to }: T) =>
    subsidy !== undefined && isAddressEqual(from, subsidy) && (!tip || isAddressEqual(to, tip.to))
  return only(
    transfers.filter(
      (transfer) =>
        isAddressEqual(transfer.to, recipient) &&
        transfer !== tip &&
        transfer !== fee &&
        !isSubsidy(transfer),
    ),
  )
}

const only = <T>(found: readonly T[]): T | undefined => (found.length === 1 ? found[0] : undefined)
