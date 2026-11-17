/** The one reader of whether the account can ride the sponsored rail. */
import { bestEffort, within, type QueryEntry, type Service } from "@obsidion/front-core"
import {
  waitForRegistrationMessage,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { ClaimSponsorDeps } from "./claimSponsorship"
import { sponsoredRailPending } from "./sponsoredRailReadiness"
import type { RegistrationPending } from "./registrationRail"

const RAIL_RECHECK_MS = 12_000

/**
 * The one reader of whether the account can ride the sponsored rail: the route gate and the upgrade
 * subscribe to it. Asked again while pending and subscribed, so a held screen opens on its own; a
 * message the rollup has yet to import is waited on through the node, then asked again.
 */
export function sponsoredRail(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  session: ClaimSponsorDeps["session"],
  rail = { read: sponsoredRailPending, imported: waitForRegistrationMessage },
): QueryEntry<RegistrationPending | false> {
  return session.page.query<[], RegistrationPending | false>("sponsoredRail", {
    async load(signal) {
      const [wallet, account, contractService] = await Promise.all([
        needs.wallet.ready(signal),
        needs.account.ready(signal),
        needs.contractService.ready(signal),
      ])
      const read = () =>
        within(rail.read({ session, wallet, account, contractService }), "sponsoredRail", {
          signal,
        })
      const waiting = await read()
      if (!waiting || waiting.pending !== "import") return waiting
      const timeoutSeconds = RAIL_RECHECK_MS / 1000
      const imported = rail.imported(
        wallet.node,
        waiting.messageHash,
        { timeoutSeconds },
        wallet.pace,
      )
      await bestEffort("timeout", within(imported, "registration message", { signal }))
      return read()
    },
    poll: RAIL_RECHECK_MS,
    final: (waiting) => waiting === false,
  })()
}
