/**
 * The direct withdrawal: DAI from Main to an Ethereum address, with no gas share. What its review
 * planned goes out as one sponsored transaction, under one signature and as one record, however many
 * messages it takes. Every other withdrawal pays through a leg, and is one message of
 * `runSponsoredBurn`.
 */
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  accountKitOf,
  allowanceBlocksSponsoredAction,
  deriveAllowanceState,
  within,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  nextOperationId,
  readClaimFpcAllowance,
  sponsoredWithdrawalCapacity,
  type ClaimSponsorContext,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation, type OperationHandle } from "../../operations/operations"
import {
  planDirectWithdrawal,
  sameWithdrawal,
  type DirectTerms,
  type ReviewedWithdrawal,
} from "./reviewedWithdrawal"
import {
  currentDeployment,
  noteSponsoredMine,
  payoutOptions,
  screenRecipient,
  sendBurn,
  sponsoredContext,
  sponsoredRecord,
  withdrawalSummary,
  type WithdrawDeps,
  type WithdrawKit,
  type WithdrawRecipient,
  type WithdrawStage,
} from "./withdrawGateway"
import { assertWithdrawalAllowed } from "./withdrawalGate"

export interface DirectWithdrawalInput extends WithdrawRecipient {
  /** What leaves the balance, every fee inside it, in DAI base units. */
  amountAtomic: bigint
  reviewed: ReviewedWithdrawal
}

/**
 * What a direct withdrawal is checked, planned and sent with. Each is read once, so its capacity,
 * its allowance and its transaction are the same sponsor's, and its fee is the one L1 takes.
 */
async function directContext(kit: WithdrawKit) {
  const ctx = await sponsoredContext(kit)
  const l1 = kit.session.page.chain.l1Client()
  const [{ artifact }, settlement] = await Promise.all([
    kit.tokenService.getTokenContract(),
    kit.tokenService.withdrawalSettlement(payoutOptions(l1, ctx.tuple)),
  ])
  return { ...ctx, settlement, capacity: sponsoredWithdrawalCapacity(ctx.sponsor.policy, artifact) }
}

type DirectContext = Awaited<ReturnType<typeof directContext>>

/** How long a withdrawal waits on the read of its sponsored allowance before it goes on without. */
const ALLOWANCE_CHECK_TIMEOUT_MS = 8_000

/**
 * Refuses a withdrawal on an allowance the read proves used up: none left, on a rail that never
 * renews. Any other answer, a failed read or a late one leaves it to the chain. The withdrawal is
 * one use, whatever its messages.
 */
async function assertAllowanceLeft(
  { wallet, account }: WithdrawKit,
  { fpcAddress, fpcArtifact, railId, payer }: ClaimSponsorContext,
  readAllowance: typeof readClaimFpcAllowance,
): Promise<void> {
  const user = payer ?? account.getAddress()
  const read = readAllowance(wallet, fpcAddress, fpcArtifact, user, railId)
  const allowance = await bestEffort(
    "unknown",
    within(read, "withdrawal allowance", { ms: ALLOWANCE_CHECK_TIMEOUT_MS }),
  )
  if (allowance && allowanceBlocksSponsoredAction(deriveAllowanceState(allowance)))
    throw new WalletError("sponsorship.allowanceExhausted")
}

/** The review's plan, made again on what the send settles through; refused unless it is the same. */
function planAgain(
  { amountAtomic, reviewed }: DirectWithdrawalInput,
  { settlement, capacity }: DirectContext,
  txAmountCap: bigint,
): ReviewedWithdrawal {
  const { executor, relayerTip, finalizationRequest } = settlement
  const terms: DirectTerms = {
    portal: finalizationRequest.portal.toString(),
    executor: executor.address.toString(),
    withdrawalFee: executor.fee,
    withdrawalRelayerTip: relayerTip,
    proverTip: reviewed.terms.proverTip,
  }
  const plan = planDirectWithdrawal(amountAtomic, terms, { txAmountCap, capacity })
  if (!plan) throw new WalletError("withdraw.bridgeBelowFloor")
  if (!sameWithdrawal(plan, reviewed)) throw new WalletError("deposit.feeChanged")
  return plan
}

/** Sends `plan` as one transaction, recorded once the account has signed it. */
async function sendPlanned(
  op: OperationHandle,
  kit: WithdrawKit,
  ctx: DirectContext,
  input: DirectWithdrawalInput,
  { messages, terms }: ReviewedWithdrawal,
  onStage: (stage: WithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const count = BigInt(messages.length)
  const { record, result } = await sendBurn(
    {
      op,
      session: kit.session,
      record: {
        ...sponsoredRecord(kit, ctx, input, input.amountAtomic, {
          withdrawalFee: count * terms.withdrawalFee,
          relayerTip: count * terms.withdrawalRelayerTip,
          proverTip: terms.proverTip,
        }),
        deployment: await currentDeployment(ctx.tuple, "stablecoin"),
      },
      amounts: messages.map(({ amountAtomic }) => amountAtomic),
    },
    ({ seed, stamp }) =>
      kit.tokenService.exitMessagesToL1Sponsored(
        EthAddress.fromString(input.recipient),
        messages.map((m) => ({ amount: m.amountAtomic, proverTip: m.proverTipAtomic })),
        ctx.sponsor,
        {
          operationId: op.operationId,
          settlement: ctx.settlement,
          userAccount: kit.account,
          onAuthorized: async () => {
            await seed()
            onStage("proving")
          },
          onTxHash: stamp,
        },
      ),
  )
  if (result) {
    onStage("submitting")
    noteSponsoredMine(kit, ctx.sponsor)
  }
  return record
}

/**
 * Sends the withdrawal its review planned. An amount over the account's limit, a blocked recipient,
 * a used-up allowance and a plan that changed since the review are each refused before the passkey
 * prompt, and nothing is recorded until the account has signed.
 */
export function submitDirectWithdrawal(
  deps: WithdrawDeps,
  input: DirectWithdrawalInput,
  onStage: (stage: WithdrawStage) => void,
  readAllowance = readClaimFpcAllowance,
): Promise<WithdrawalRecord> {
  const { session } = deps
  const summary = withdrawalSummary(input.amountAtomic, input.recipientAlias)
  return runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    async (op) => {
      onStage("building")
      const kit = { ...deps, ...(await accountKitOf(session)) }
      const ctx = await directContext(kit)
      const cap = await assertWithdrawalAllowed(deps, input.amountAtomic, true, ctx.capacity)
      await screenRecipient(deps, input.recipient)
      await assertAllowanceLeft(kit, ctx.sponsor, readAllowance)
      const plan = planAgain(input, ctx, cap)
      // Again, so a close while it was built cancels here, before the prompt.
      onStage("building")
      return sendPlanned(op, kit, ctx, input, plan, onStage)
    },
  )
}
