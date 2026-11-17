// A withdrawal's burn: front-core's sponsored burn, its fee paid by the ClaimFPC's registered rail as
// a payment's is.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  burnContext,
  planSwapLeg,
  runSponsoredBurn,
  type SwapRecoverer,
  type WithdrawKit,
} from "@obsidion/front-core"
import type { ClaimSponsorContext, ObsidionAccount } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import type { OpenedAccount } from "./engine"
import { sponsorshipFailure } from "./payments"

export interface WithdrawBurnDeps {
  /** Main's token. */
  token: WithdrawKit["tokenService"]
  account: ObsidionAccount
  /** Gives the token its TEE signer, which a burn needs and a balance read does not. */
  prepare(): Promise<unknown>
  /** The ClaimFPC context of the account's next batch, as its payments' is. */
  sponsor(): Promise<ClaimSponsorContext>
  /** A batch on `sponsor` mined: notes its subscription and its FPC's refuel check. */
  sponsorMined(sponsor: ClaimSponsorContext): void
  chain: WithdrawKit["chain"]
  /** The L1 the release is planned over. */
  l1: PublicClient
  session: WithdrawKit["session"]
  /** Who can take a swap's escrow back on `tuple`'s deployment: the account's Oxide account and its secret. */
  swapRecoverer(tuple: OxideEnvTuple): Promise<SwapRecoverer>
}

/**
 * The account's burns, through the web wallet's sponsored burn: it screens the recipient before any
 * record exists, and notes the batch's sponsor once it is mined. DAI burns straight to its
 * recipient, and another coin to a swap escrow that pays the recipient. The page burns no gas share
 * and no bridge-out yet.
 */
export function openWithdrawBurn(deps: WithdrawBurnDeps): OpenedAccount["burnWithdrawal"] {
  return async (op, plan, screener, onStage, onSent) => {
    if (plan.route.kind === "bridge" || plan.gasAtomic > 0n)
      throw new WalletError("invariant", "the page burns no bridge-out and no gas share")
    const { session, token } = deps
    const kit: WithdrawKit = {
      screener,
      account: deps.account,
      tokenService: {
        fetchTokenInformation: () => token.fetchTokenInformation(),
        // The reply goes once the node has the burn, inside the two minutes the app allows a signature.
        exitToL1PrivateSponsored: (recipient, amount, sponsor, options) =>
          token.exitToL1PrivateSponsored(recipient, amount, sponsor, {
            ...options,
            async onTxHash(txHash, tx) {
              await options.onTxHash?.(txHash, tx)
              const seeded = await bestEffort("unknown", session.withdrawals.byHash(txHash))
              if (seeded) onSent({ localId: seeded.localId, txHash })
            },
          }),
      },
      session,
      chain: deps.chain,
      l1: () => deps.l1,
      sponsor: deps.sponsor,
      sponsorMined: deps.sponsorMined,
    }
    try {
      const [context] = await Promise.all([burnContext(kit, plan.recipient), deps.prepare()])
      const swapCommit = plan.route.kind === "swap" ? plan.route.quote : undefined
      const swap = await planSwapLeg(
        deps.chain,
        deps.swapRecoverer,
        plan.coin,
        plan.recipient,
        plan.burnAtomic,
        swapCommit,
        context.tuple,
        plan.proverTip,
      )
      const burn = {
        recipient: plan.recipient,
        recipientAlias: plan.name,
        amount: plan.burnAtomic,
        proverTip: plan.proverTip,
        swap,
        swapCommit,
      }
      return (await runSponsoredBurn(op, kit, context, burn, onStage)).record
    } catch (e) {
      throw sponsorshipFailure(e)
    }
  }
}
