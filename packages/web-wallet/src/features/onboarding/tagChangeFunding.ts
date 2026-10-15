/**
 * The tag change's funding, in the old account's session: one sponsored batch burns the new tag's
 * registration slice to its SIPA (the golden-ticket burn) and sends the rest of the balance to the
 * new account. The burn is a `tag_change` withdrawal and the transfer a send row, both in the old
 * account's storage.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Fr } from "@aztec/aztec.js/fields"
import type { Address } from "viem"
import { QueueStatus } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  allowanceCovers,
  deriveAllowanceState,
  goldenTicketCoverage,
  isSettledSipaPhase,
  isUnfundedSipaDeposit,
  PendingPaylinkMigrationStore,
  resolveAssetConstants,
  SIPADepositStore,
  TransactionStorage,
  WITHDRAWAL_TERMINAL_PHASES,
  type PaylinkTransaction,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  nextOperationId,
  readClaimFpcAllowance,
  TokenService,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { isFlowCancelled, runOperation } from "../operations/operations"
import { getSavingsMoveStore } from "../savings/savingsMoveStore"
import { getSavingsTuple } from "../savings/savingsGateway"
import {
  burnContext,
  getWithdrawalStore,
  runSponsoredBurn,
  type WithdrawDeps,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"

export interface TagChangeTarget {
  tag: string
  /** The new account, minted in this wallet. */
  account: ObsidionAccount
  secretKey: Fr
  sipaAddress: string
  schedule: RegistrationSchedule
}

const isOpenCreatedLink = (tx: Transaction) => {
  const link = tx as PaylinkTransaction
  return (
    link.emailPaymentAction === "Pay To Email" &&
    tx.status !== "failed" &&
    !link.isClaimed &&
    !link.isRefunded &&
    !link.isMigrated
  )
}

/** Why this account cannot change its tag now, or undefined. Reads only; no prompt. */
export async function tagChangeRefusal(deps: WithdrawDeps): Promise<string | undefined> {
  const deposits = SIPADepositStore.get(webStorage)
  const withdrawals = getWithdrawalStore()
  const moves = getSavingsMoveStore()
  const migrations = PendingPaylinkMigrationStore.get(webStorage)
  await Promise.all([deposits.load(), withdrawals.load(), moves.load(), migrations.load()])

  if (deposits.list().some((r) => !isSettledSipaPhase(r.phase) && !isUnfundedSipaDeposit(r)))
    return "Wait for your deposit to finish first."
  if (withdrawals.list().some((r) => !WITHDRAWAL_TERMINAL_PHASES.has(r.phase)))
    return "Wait for your withdrawal to finish first."
  if (
    moves
      .list()
      .some(
        (m) => m.endTime === undefined && withdrawals.get(m.withdrawalLocalId)?.phase !== "failed",
      )
  )
    return "Wait for your savings move to finish first."
  if (migrations.list().some((r) => r.status !== "resolved"))
    return "Wait for your payment links on the old network to be reclaimed first."
  if ((await deps.wallet.pendingTxStore.list()).length > 0)
    return "Wait for your pending transaction to finish first."
  if ((await TransactionStorage.get(webStorage).getTransactions()).some(isOpenCreatedLink))
    return "Cancel your open payment links first."

  const savings = await getSavingsTuple(getConfig())
  if (savings) {
    const shares = await TokenService.create(
      deps.wallet,
      deps.account,
      AztecAddress.fromStringUnsafe(savings.l2Token),
    ).then((token) => token.getBalance())
    if (shares > 0n) return "Move your savings back first."
  }
  return undefined
}

/**
 * Funds the new tag and moves the balance to it. Every refusal is thrown as its copy before the
 * passkey prompt. `proverTip` is the speed row's.
 */
export function runTagChangeFunding(
  deps: WithdrawDeps,
  target: TagChangeTarget,
  proverTip: bigint,
  onStage: (stage: WithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  return runOperation(
    {
      operationId: nextOperationId("withdraw"),
      flow: "withdraw",
      summary: `Change to @${target.tag}`,
    },
    async (op) => {
      onStage("building")
      const refusal = await tagChangeRefusal(deps)
      if (refusal) throw new Error(refusal)

      const cut = await currentFpcFundingCut()
      const balance = await deps.tokenService.getBalance()
      const coverage = goldenTicketCoverage(
        balance,
        target.schedule,
        { withdrawalCut: cut, depositCut: cut },
        proverTip,
      )
      if (!coverage.covers) throw new Error(`Your balance doesn't cover @${target.tag}.`)

      const sipa = target.sipaAddress as Address
      const ctx = await burnContext(deps, sipa)
      const allowance = await readClaimFpcAllowance(
        deps.wallet,
        ctx.sponsor.fpcAddress,
        ctx.sponsor.fpcArtifact,
        deps.account.getAddress(),
        ctx.sponsor.railId,
      )
      if (!allowanceCovers(deriveAllowanceState(allowance), 1))
        throw new Error("No sponsored transactions left. Try again once your allowance renews.")

      await deps.contractService.registerUserAccount(
        await target.account.getContractInstance(),
        target.secretKey,
        undefined,
        deps.wallet.pxe,
      )

      const newAddress = target.account.getAddress().toString()
      const rows = TransactionStorage.get(webStorage)
      const token = await deps.tokenService.fetchTokenInformation()
      const asset = resolveAssetConstants(getConfig().network).DAI
      const transferDisplay = await deps.tokenService.formatAmount(coverage.immediate)
      await rows.addTokenTransaction(
        "send",
        {
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          logo: asset.logo,
          price: asset.price,
          amount: Number(transferDisplay),
        },
        "pending",
        undefined,
        newAddress,
        op.operationId,
        undefined,
        undefined,
        target.tag,
      )
      const patchRow = (updater: (tx: Transaction) => void) =>
        rows.updateTransaction((tx) => tx.queueId === op.operationId, updater)

      try {
        const result = await runSponsoredBurn(
          op,
          deps,
          ctx,
          {
            recipient: sipa,
            recipientAlias: `@${target.tag}`,
            amount: coverage.burn,
            proverTip,
            record: { intent: "tag_change" },
            send: {
              recipient: target.account.getAddress(),
              amount: coverage.immediate,
              recipientTag: target.tag,
            },
          },
          onStage,
        )
        const txHash = result.record.l2TxHash
        await patchRow((tx) => {
          if (txHash) tx.txHash = txHash
          if (!result.mined) return
          tx.status = "success"
          tx.detailedStatus = QueueStatus.SUCCESS
        }).catch(console.warn)
        return result
      } catch (err) {
        if (isFlowCancelled(err)) {
          await rows.removeTransaction((tx) => tx.queueId === op.operationId).catch(() => {})
        } else {
          await patchRow((tx) => {
            tx.status = "failed"
            tx.detailedStatus = QueueStatus.FAILED
            tx.error = err instanceof Error ? err.message : String(err)
          }).catch(() => {})
        }
        throw err
      }
    },
  )
}
