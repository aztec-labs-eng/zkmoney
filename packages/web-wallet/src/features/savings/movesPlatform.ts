/**
 * The web's part of the moves ports: the unlocked passkey account, the L1 wallet a call goes out
 * from, the registered rail's sponsor, Main's limit and the words.
 */
import { RAIL_REGISTERED, WalletError, type MovesPlatform } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import type { Session } from "../../session/session"
import { assertWithinWithdrawalLimit, sharesBurnLimitProblem } from "../limits/withdrawalLimit"
import { claimSponsorContext, type ClaimSponsorDeps } from "../registration/claimSponsorship"
import { l1ExitChannel, walletRecoverer, type MoveSendWatch } from "../withdraw/swapRecovery"
import { noteSponsoredMine } from "../withdraw/withdrawGateway"
import { moveSummary } from "./moveSummary"
import copy from "./movesPlatform.copy"

/** What the session's moves take from the web. */
export function movesPlatform(
  session: ClaimSponsorDeps["session"] & Pick<Session, "auth" | "page">,
): MovesPlatform<MoveSendWatch> {
  return {
    secretKey: () => session.auth.getSecretKey(),
    l1: () => l1PublicClient(session.page.config),
    recoverer: (l1) => walletRecoverer(session, l1),
    l1Exit: (title, paid, watch) => l1ExitChannel(session, title, paid, watch),
    sponsoring: (parts) => {
      const kit = { ...parts, session }
      return {
        sponsor: () => claimSponsorContext(kit, RAIL_REGISTERED),
        sponsorMined: (sponsor) => noteSponsoredMine(kit, sponsor, "move"),
      }
    },
    assertWithinLimit: (direction, amount, cap) => {
      if (direction === "in") assertWithinWithdrawalLimit(amount, cap)
      else if (sharesBurnLimitProblem(amount, cap))
        throw new WalletError("move.overNetworkLimit", `${amount} over ${cap}`)
    },
    copy: { ...copy, summary: moveSummary },
  }
}
