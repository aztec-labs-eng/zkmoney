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

/** What a withdrawal's request names of its payout, whichever executor runs it. */
export interface PayoutTerms {
  recipient: Address
  /** The token paid out: the portal's asset, unless the route converts it. */
  token: Address
  /** In the portal's asset. The finalizer picks who gets it, which can be `recipient`. */
  relayerTip: bigint
}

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
 * The terms in the signed request of a withdrawal through the plain or the stablecoin executor, from a portal of
 * `asset`. Throws on another executor's payload.
 */
export function requestedPayout(finalizationRequest: Hex, asset: Address): PayoutTerms {
  const { userPayload } = decodeFinalizationData(Buffer.from(finalizationRequest.slice(2), "hex"))
  const { recipient, relayerTip, stablecoin } = decodeWalletWithdrawalPayload(userPayload)
  const tokens: Record<StablecoinWithdrawalRoute, Address> = {
    [StablecoinWithdrawalRoute.DAI]: asset,
    [StablecoinWithdrawalRoute.USDC]: getAddress(MAINNET_USDC.toString()),
    [StablecoinWithdrawalRoute.USDT]: getAddress(MAINNET_USDT.toString()),
  }
  return {
    recipient: getAddress(recipient.toString()),
    token: tokens[stablecoin?.route ?? StablecoinWithdrawalRoute.DAI],
    relayerTip,
  }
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

  const recovered = parseEventLogs({
    abi: StablecoinWithdrawalExecutorAbi,
    eventName: "Recovered",
    logs,
    args: { withdrawalId },
  }).find((log) => isAddressEqual(log.address, executor))
  if (recovered) {
    const { recipient: beneficiary, amount } = recovered.args
    return { kind: "recovered", beneficiary, amount }
  }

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

  const received = transfers.filter(
    ({ token, to, logIndex }) =>
      logIndex > funding.logIndex &&
      isAddressEqual(token, terms.token) &&
      isAddressEqual(to, terms.recipient),
  )
  const payout = isAddressEqual(terms.token, asset)
    ? withoutTip(received, terms.relayerTip, executor)
    : only(received)
  return payout ? { kind: "paid", amount: payout.value } : { kind: "unknown" }
}

/**
 * The payout among what the recipient received in the tip's own token. One transfer of the tip's amount is taken for
 * the tip, so a lone one, which can be either, leaves none. Who gets the tip also gets the plain executor's gas
 * subsidy, whose amount no request names, but it comes from the subsidy contract and the payout from the executor.
 */
function withoutTip<T extends { from: Address; value: bigint }>(
  received: readonly T[],
  relayerTip: bigint,
  executor: Address,
): T | undefined {
  const tip = relayerTip > 0n ? received.findIndex(({ value }) => value === relayerTip) : -1
  const rest = received.filter((_, i) => i !== tip)
  return only(rest) ?? only(rest.filter(({ from }) => isAddressEqual(from, executor)))
}

const only = <T>(found: readonly T[]): T | undefined => (found.length === 1 ? found[0] : undefined)
