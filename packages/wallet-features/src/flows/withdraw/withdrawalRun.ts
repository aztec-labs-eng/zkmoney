/**
 * A withdrawal over the network's maximum, sent as several. Each part is an ordinary withdrawal,
 * with its own Operation and record, and goes out once the one before is mined. A part that fails
 * or is left to the chain ends the run, and the parts already sent go on by themselves.
 */
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  INTENTS_PER_SIGNATURE,
  accountKitOf,
  allowanceCovers,
  deriveAllowanceState,
  readSponsoredAllowance,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  chainInfoFields,
  nextOperationId,
  readClaimFpcAllowance,
  signIntents,
  type PreparedSponsoredExit,
} from "@obsidion/sdk"
import { withdrawalLimitRefusal } from "../../limits/withdrawalLimit"
import { withdrawalParts, type WithdrawalParts } from "../../limits/withdrawalParts"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBegunOperation } from "../../operations/operations"
import {
  burnContext,
  runSponsoredBurn,
  withdrawalOptions,
  withdrawalSummary,
  type BurnContext,
  type SignedPart,
  type WithdrawDeps,
  type WithdrawKit,
  type WithdrawStage,
} from "./withdrawGateway"
import type { WithdrawPlan } from "./withdrawQuoteView"
import { assertWithdrawalAllowed, type WithdrawalGateDeps } from "./withdrawalGate"

/**
 * Refuses a plan over the account's limit, or whose parts are not the ones `burnAtomic` splits into
 * at the network's maximum: the run burns the parts, and does not trust the plan for them.
 */
async function assertPartsAllowed(
  deps: WithdrawalGateDeps,
  { burnAtomic, route }: WithdrawPlan,
  parts: WithdrawalParts,
): Promise<void> {
  const direct = route.kind === "direct"
  const cap = await assertWithdrawalAllowed(deps, burnAtomic, direct, parts.larger)
  const expected = withdrawalParts(burnAtomic, cap)
  const sizes = ["count", "larger", "largerCount", "smaller"] as const
  if (sizes.some((size) => expected?.[size] !== parts[size]))
    throw withdrawalLimitRefusal("protocol")
  if (direct && parts.smaller <= route.quote.floorAtomic)
    throw new WalletError("withdraw.bridgeBelowFloor")
}

/**
 * Refuses a run the payer's allowance is short of. A failed read proves nothing, nor does a zero
 * that may renew: the chain decides.
 */
async function assertAllowanceCovers(
  kit: WithdrawKit,
  uses: number,
  readAllowance: typeof readClaimFpcAllowance,
): Promise<void> {
  const read = await bestEffort("unknown", readSponsoredAllowance(kit, readAllowance))
  const state = read && deriveAllowanceState(read.allowance)
  if (state && state.kind !== "renewal-unknown" && !allowanceCovers(state, uses))
    throw new WalletError("sponsorship.allowanceExhausted")
}

/** What each part burns, in the order they are sent. */
const partAmounts = ({ count, larger, largerCount, smaller }: WithdrawalParts): bigint[] =>
  Array.from({ length: Number(count) }, (_, i) => (i < largerCount ? larger : smaller))

/** How many passkey prompts a run of `parts` asks for, all before its first burn. */
export const promptsOf = ({ count }: WithdrawalParts): number =>
  Math.ceil(Number(count) / INTENTS_PER_SIGNATURE)

/** Asks for every signature the run needs, each over as many parts as one covers. */
async function signParts(
  { wallet, account }: WithdrawKit,
  exits: readonly PreparedSponsoredExit[],
): Promise<SignedPart[]> {
  const chainInfo = await chainInfoFields(wallet)
  const signer = account.getAuthProvider()
  const signed: SignedPart[] = []
  for (let at = 0; at < exits.length; at += INTENTS_PER_SIGNATURE) {
    const covered = exits.slice(at, at + INTENTS_PER_SIGNATURE)
    const intents = covered.map((exit) => exit.intent)
    const witness = await signIntents(signer, account.getAddress(), chainInfo, intents)
    // The first part sent writes the note the others spend, so it alone carries the signature.
    covered.forEach((prepared, i) =>
      signed.push({ prepared, preauthorized: i === 0 ? { intents, witness } : { intents } }),
    )
  }
  return signed
}

/**
 * Sends `plan` as `parts`, and calls `onPart` as each one is sent. Resolves with the first part's
 * record, and rejects when a part fails, whether or not one went out before it.
 */
export function submitWithdrawalInParts(
  deps: WithdrawDeps,
  plan: WithdrawPlan,
  parts: WithdrawalParts,
  onStage: (stage: WithdrawStage) => void,
  onPart?: (record: WithdrawalRecord) => void,
  readAllowance = readClaimFpcAllowance,
): Promise<WithdrawalRecord> {
  const { prover } = deps.session.page
  // One user flow for the whole run, so no background proof starts between two parts.
  return prover.runUserFlow(async () => {
    onStage("building")
    const kit = { ...deps, ...(await accountKitOf(deps.session)) }
    const amounts = partAmounts(parts)
    await assertPartsAllowed(deps, plan, parts)
    await assertAllowanceCovers(kit, amounts.length, readAllowance)
    const ctx = await burnContext(kit, plan.recipient)
    const l1 = deps.session.page.chain.l1Client()
    const exits = await kit.tokenService.prepareSponsoredExits(
      EthAddress.fromString(plan.recipient),
      amounts,
      ctx.sponsor,
      {
        userAccount: kit.account,
        withdrawal: { ...withdrawalOptions(l1, ctx.tuple), stablecoin: { route: "DAI" } },
        proverTip: plan.proverTip,
      },
    )
    return sendParts(kit, ctx, plan, amounts, exits, onStage, onPart)
  })
}

/** Signs `exits` and sends them one after another, each under an Operation of its own. */
async function sendParts(
  kit: WithdrawKit,
  ctx: BurnContext,
  { recipient, name, provenance, proverTip }: WithdrawPlan,
  amounts: readonly bigint[],
  exits: readonly PreparedSponsoredExit[],
  onStage: (stage: WithdrawStage) => void,
  onPart?: (record: WithdrawalRecord) => void,
): Promise<WithdrawalRecord> {
  const { session } = kit
  const { operations, page } = session
  /** The Operations of the parts still to send, in order. */
  const waiting = amounts.map(() => nextOperationId("withdraw"))
  const dropWaiting = async () => {
    for (const id of waiting.splice(0))
      await bestEffort("storage.unavailable", operations.remove(id))
  }
  // Nothing proves between two parts: handed off, the next one keeps the keep-open notice up.
  const handOffNext = async () => {
    const [next] = waiting
    if (next === undefined) return
    const handedOff = { type: "handedOff", at: page.now() } as const
    await bestEffort("storage.unavailable", operations.apply(next, handedOff))
  }
  try {
    const at = page.now()
    for (const [i, operationId] of waiting.entries()) {
      const summary = withdrawalSummary(amounts[i]!, name)
      await operations.begin({ operationId, flow: "withdraw", summary }, at)
    }
    // Before the prompts, so a close while the run builds cancels it here.
    onStage("proving")
    let first: WithdrawalRecord | undefined
    for (const [i, part] of (await signParts(kit, exits)).entries()) {
      const burn = {
        recipient,
        recipientAlias: name,
        recipientProvenance: provenance,
        amount: amounts[i]!,
        proverTip,
        part,
      }
      const { record, mined } = await runBegunOperation(
        session,
        flowCancelled(page.platform),
        waiting.shift()!,
        async (op) => {
          let goesOn = false
          try {
            const sent = await runSponsoredBurn(op, kit, ctx, burn, onStage)
            goesOn = sent.mined
            return sent
          } finally {
            // Before this part's Operation ends, so the notice passes to the next part, or tells of
            // this one's failure.
            await (goesOn ? handOffNext() : dropWaiting())
          }
        },
      )
      first ??= record
      onPart?.(record)
      if (!mined) break
    }
    return first!
  } finally {
    await dropWaiting()
  }
}
