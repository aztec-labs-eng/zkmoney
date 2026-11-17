// A withdrawal's burn: front-core's sponsored burn, its fee paid by the ClaimFPC's registered rail as
// a payment's is.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { burnContext, runSponsoredBurn, type WithdrawKit } from "@obsidion/front-core"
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
}

/**
 * The account's burns, through the web wallet's sponsored burn: it screens the recipient before any
 * record exists, and notes the batch's sponsor once it is mined. The page quotes no swap, so it
 * burns DAI straight to its recipient.
 */
export function openWithdrawBurn(deps: WithdrawBurnDeps): OpenedAccount["burnWithdrawal"] {
  return async (op, plan, screener, onStage, onSent) => {
    if (plan.route.kind !== "direct" || plan.gasAtomic > 0n)
      throw new WalletError("invariant", "the page burns DAI straight to its recipient alone")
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
      const burn = {
        recipient: plan.recipient,
        recipientAlias: plan.name,
        amount: plan.burnAtomic,
        proverTip: plan.proverTip,
      }
      return (await runSponsoredBurn(op, kit, context, burn, onStage)).record
    } catch (e) {
      throw sponsorshipFailure(e)
    }
  }
}
