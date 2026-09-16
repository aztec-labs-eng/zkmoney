/**
 * The bearer cash-out: burn a vouchered link's escrow straight to an Ethereum address, for a holder
 * with no zk.money account.
 *
 * Nothing here touches an account. The escrow's keys come from the link, the fee comes from the
 * voucher its creator gifted it, and the enclave co-signs the burn as it does every token
 * operation. What the link cannot supply is the destination, so the address is screened at the
 * commit point exactly as the wallet's own withdraw screens it.
 *
 * The burn lands in the shared withdrawal store, so oxide's relayer finalizes it and the tracker
 * walks it to `done` like any other. Its provenance says nobody here owns the destination.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import { formatUnits, type Address } from "viem"
import {
  decodePaylinkInline,
  exitPaylinkWithVoucher,
  nextOperationId,
  paylinkVoucherUses,
  readPaylinkEscrowNote,
  type ContractService,
  type ObsidionWallet,
  type TeeSigner,
  type PaylinkL1Proof,
} from "@obsidion/sdk"
import {
  DEFAULT_CONTRACTS,
  tokenDecimalsForNetwork,
  WALLET_TOKEN_SYMBOL,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import {
  newWithdrawalLocalId,
  withdrawalRecipients,
  paylinkIdentity,
  type AddressScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { trackPaylinkSubmission } from "@obsidion/front-core"
import { withTimeout } from "../../lib/withTimeout"
import { claimSponsorRail } from "../onboarding/claimSponsorship"
import { RAIL_VOUCHER } from "../onboarding/rails"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { runUserFlow } from "../provingGate"
import type { WithdrawalReceiveAsset } from "../withdraw/withdrawAssets"
import {
  currentDeployment,
  ensureWithdrawalTracker,
  getWithdrawalStore,
  planSwapLeg,
  publishedBurn,
  swapRecordFields,
  type SwapCommit,
  type SwapLeg,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"

/** Wallet + contracts + the enclave signer: everything a bearer exit needs, and no account. */
export interface PaylinkExitDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  teeSigner: TeeSigner
}

/** The voucher rail's sponsor context plus the link's escrow, registered in this PXE. */
async function voucherDeps(
  deps: Pick<PaylinkExitDeps, "wallet" | "contractService">,
  fragment: string,
) {
  const { sponsor } = await claimSponsorRail(deps, RAIL_VOUCHER)
  return {
    wallet: deps.wallet,
    contractService: deps.contractService,
    sponsor,
    params: decodePaylinkInline(fragment),
  }
}

/** Bound on the escrow read; the visitor page holds its CTAs until this settles. */
const VOUCHER_READ_TIMEOUT_MS = 10_000

/**
 * Sponsored transactions this link's escrow still holds — how many cash-outs it can pay for. Zero
 * for a link created without a voucher, and for one whose voucher has been spent. Registering the
 * escrow in this PXE is part of the read, so it is slower than a plain simulation.
 */
export async function linkVoucherUses(
  deps: Pick<PaylinkExitDeps, "wallet" | "contractService">,
  fragment: string,
): Promise<number> {
  const { params, ...rest } = await voucherDeps(deps, fragment)
  return withTimeout(paylinkVoucherUses(rest, params), VOUCHER_READ_TIMEOUT_MS)
}

/** Stable recovery identity of a link's withdrawal record. */
export function linkWithdrawalIdentity(fragment: string) {
  return { id: paylinkIdentity(decodePaylinkInline(fragment)) }
}

/** What the recipient is left with after the portal's fee: the finalizer's tip and its funding cut. */
export function cashOutNet(amountAtomic: bigint, fpcFundingCut: bigint): bigint {
  const net = amountAtomic - WITHDRAW_PROCESSOR_TIP - fpcFundingCut
  return net > 0n ? net : 0n
}

/** Bearer burns in flight, by fragment: a second confirm while one proves joins it instead of re-burning. */
const inFlight = new Map<string, Promise<WithdrawalRecord>>()

/**
 * Burn the link's escrow to `recipient`, swap route included (a non-DAI output burns to the planned
 * escrow with the deploy broadcast riding the burn). Returns the persisted record, already mined on
 * L2 and armed with the chain watcher; the L1 release is oxide's relayer, as for every withdrawal.
 */
export function cashOutLink(
  deps: PaylinkExitDeps & { screener: AddressScreener },
  fragment: string,
  recipient: Address,
  onStage?: (stage: WithdrawStage) => void,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  /** Live quote at confirm time; persisted so the detail sheet can show the output estimate. */
  quote?: SwapCommit,
  zkProof?: PaylinkL1Proof,
  /** A leg planned ahead of the burn (an email proof binds to its escrow); planned here otherwise. */
  swap?: SwapLeg,
): Promise<WithdrawalRecord> {
  const live = inFlight.get(fragment)
  if (live) return live
  const run = runUserFlow(() =>
    cashOutLinkFlow(deps, fragment, recipient, onStage, receiveAsset, quote, zkProof, swap),
  ).finally(() => inFlight.delete(fragment))
  inFlight.set(fragment, run)
  return run
}

/**
 * The swap leg of a bearer cash-out, sized off the escrow note's `amount` (the link carries none).
 * A bearer has no passkey secret; its destination wallet owns escrow recovery.
 */
export function planCashOutSwap(
  deps: Pick<PaylinkExitDeps, "wallet">,
  amount: bigint,
  recipient: Address,
  receiveAsset: WithdrawalReceiveAsset,
  quote?: SwapCommit,
): Promise<SwapLeg | undefined> {
  return planSwapLeg(deps.wallet, receiveAsset, recipient, amount, quote, recipient)
}

async function cashOutLinkFlow(
  deps: PaylinkExitDeps & { screener: AddressScreener },
  fragment: string,
  recipient: Address,
  onStage?: (stage: WithdrawStage) => void,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  zkProof?: PaylinkL1Proof,
  planned?: SwapLeg,
): Promise<WithdrawalRecord> {
  onStage?.("building")
  const network = getConfig().network
  const store = getWithdrawalStore()
  await store.load()

  // Re-screen at the commit point, before the burn: oxide's relayer enforces the same policy when
  // it batches, where a blocked recipient means a burned-but-never-finalized withdrawal. A screener
  // throw (verdict unknown) aborts too — fail closed.
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) {
    throw new Error(verdict.reason?.message ?? "This address can't receive withdrawals")
  }

  const { params, ...voucher } = await voucherDeps(deps, fragment)
  const { amount } = await readPaylinkEscrowNote(voucher, params)
  const fpcFundingCut = await currentFpcFundingCut()
  if (amount <= WITHDRAW_PROCESSOR_TIP + fpcFundingCut) {
    throw new Error("This link holds too little to cover the withdrawal fee")
  }
  const tokenAddress = await deps.contractService.getContractAddress(DEFAULT_CONTRACTS.oxideToken)
  if (!tokenAddress) throw new Error("The token isn't available on this network")
  // The escrow is sized off the note; the burn refuses to sign if the note holds anything else.
  // A bearer has no passkey secret; its destination wallet owns escrow recovery.
  const swap = planned ?? (await planCashOutSwap(deps, amount, recipient, receiveAsset, quote))

  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const operationId = nextOperationId("paylink-claim")
  const localId = newWithdrawalLocalId()
  const record = await store.create({
    localId,
    operationId,
    recipient,
    // Whoever held the link typed this address; no contact in this browser stands behind it.
    recipientProvenance: "saved-recipient",
    source: "paylink",
    paylinkId: paylinkIdentity(params),
    amount: formatUnits(cashOutNet(amount, fpcFundingCut), decimals),
    rawAmount: amount.toString(),
    processorTip: WITHDRAW_PROCESSOR_TIP.toString(),
    fpcFundingCut: fpcFundingCut.toString(),
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    phase: "submitting",
    startTime: Date.now(),
    deployment: await currentDeployment(),
    ...swapRecordFields(swap, quote),
  })

  let exit: Awaited<ReturnType<typeof exitPaylinkWithVoucher>>
  const submission = trackPaylinkSubmission(store, localId, operationId)
  try {
    if (getConfig().network !== network) throw new Error("Network changed — reopen the link")
    onStage?.("proving")
    exit = await exitPaylinkWithVoucher({
      ...voucher,
      params,
      tokenAddress,
      signer: deps.teeSigner,
      // Off the persisted record, so what the burn pays can never drift from what was written.
      l1Recipient: EthAddress.fromString(withdrawalRecipients(record).release),
      ...(swap ? { withdrawal: { swap: swap.plan.escrowArgs } } : {}),
      operationId,
      zkProof,
    })
  } catch (err) {
    const pending = await submission.recover(deps.wallet.node)
    if (pending) {
      await ensureWithdrawalTracker(deps.wallet)
        .then((tracker) => tracker?.watch(pending))
        .catch(() => {})
      return pending
    }
    const message = err instanceof Error ? err.message : "Cash-out failed"
    // A closed passkey prompt lands before the burn: drop the seed rather than fail it.
    if (isPasskeyCancelled(err)) await store.remove(localId).catch(() => {})
    else await store.patch(localId, { phase: "failed", error: message }).catch(() => {})
    throw err
  } finally {
    await submission.stop()
  }
  // From here the burn is mined. A storage/tracker failure must never make it retryable.
  onStage?.("submitting")
  // The burn's own figures, not the link packet's: the escrow note is what was spent.
  const published = await publishedBurn(deps.wallet.node, exit.txHash).catch(() => undefined)
  const mined = await store.markMined(
    localId,
    exit.txHash,
    exit.blockNumber,
    (published?.amount ?? exit.amount).toString(),
    (published?.processorTip ?? WITHDRAW_PROCESSOR_TIP).toString(),
  )
  // Mined and irreversible: arming the watcher must not fail the record, and the tracker resumes
  // from `l2_mined` on the next boot if it does.
  try {
    const tracker = await ensureWithdrawalTracker(deps.wallet)
    await tracker?.watch(mined)
  } catch (e) {
    console.warn("paylink cash-out mined; arming the watcher failed, tracking resumes on boot", e)
  }
  return mined
}
