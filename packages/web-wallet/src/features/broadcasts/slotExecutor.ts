/** The session's deposit-address broadcasts: front-core's executor over this page's reads and rail. */
import {
  broadcastTxHashes,
  RAIL_REGISTERED,
  slotBroadcastExecutor,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type Service,
  type SipaDiscovery,
  type SipaKeys,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { registeredOxideToken } from "@obsidion/front-core"
import type { ExecutorSession } from "../../session/session"
import { sipaRailPage } from "../deposit/sipaRailPage"
import { claimSponsorContext } from "../registration/claimSponsorship"

export { broadcastTxHashes }

/** The session's stores and SIPA services: a visitor has no keys. */
// Spelled out: a `Pick<Session, "sipaKeys">` here types the services by the tasks that build them.
type SlotSession = ExecutorSession & {
  sipaKeys: Service<SipaKeys> | null
  sipaDiscovery: () => Service<SipaDiscovery>
}

/** What the broadcasts task runs for the account's own deposit addresses. */
export function slotExecutor(
  wallet: ObsidionWallet,
  session: SlotSession,
): BroadcastExecutor<BroadcastJobOf<"slot">> {
  const { page } = session
  return slotBroadcastExecutor({
    wallet,
    page: { ...sipaRailPage(page), chain: page.chain },
    sipaDeposits: session.sipaDeposits,
    sipaKeys: session.sipaKeys,
    sipaDiscovery: session.sipaDiscovery,
    backupRotations: session.backupRotations,
    contractService: session.contractService,
    sponsor: (account, contractService) =>
      claimSponsorContext({ session, wallet, account, contractService }, RAIL_REGISTERED),
    oxideToken: (contractService, l2Token) =>
      registeredOxideToken(wallet, contractService, l2Token),
    subscriptionChecks: session.subscriptionChecks,
    oweFpcRefuel: session.oweFpcRefuel,
    now: page.now,
  })
}
