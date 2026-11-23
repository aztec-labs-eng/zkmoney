/**
 * Whether the sponsored rail can carry a subscribe for this account yet, and why not when it cannot.
 *
 * This answers readiness, not billability: it asks whether this account can ride the sponsored rail
 * at all, and it supplies no operation calls, so it cannot say that any particular batch will be
 * paid for. The route gate uses it to hold flows that would only be refused on chain, and the
 * upgrade to tell an account still being set up on this version.
 */
import {
  bestEffort,
  within,
  type QueryEntry,
  type QueryState,
  type ReadonlyStore,
  type Service,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  waitForRegistrationMessage,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { claimSponsorContext, type ClaimSponsorDeps } from "./claimSponsorship"
import { RegistrationPendingError, type RegistrationPending } from "./registrationRail"
import { RAIL_REGISTERED } from "./rails"
import { useSession } from "../../session/session"

/**
 * Why this account cannot ride the sponsored rail yet, or false when it can: it holds a subscription
 * note, or its registration message is ready. A read that cannot answer is `read-error`, which
 * blocks the route and is re-asked on the same timer, so an outage never reads as ready.
 */
export async function sponsoredRailPending(
  deps: Parameters<typeof claimSponsorContext>[0],
): Promise<RegistrationPending | false> {
  try {
    await claimSponsorContext(deps, RAIL_REGISTERED)
    return false
  } catch (error) {
    if (error instanceof RegistrationPendingError) return error.state
    return { pending: "read-error" }
  }
}

/** Why the account last could not ride the sponsored rail; false when it can, undefined unread. */
export type RailPending = RegistrationPending | false | undefined

/** The `sponsoredRail` query; a visitor's is never read. */
export type RailQuery = ReadonlyStore<QueryState<RegistrationPending | false>>

/** The last answer of the `sponsoredRail` query. */
export const railPendingOf = (s: QueryState<RegistrationPending | false>): RailPending =>
  s.status === "ready" ? s.value : undefined

/**
 * Whether the account still waits to ride the sponsored rail, from the `sponsoredRail` task.
 * A `false` means the account can ride the rail, not that any given batch is paid for.
 */
export function useSponsoredRailPending(): boolean | undefined {
  return useStore(useSession().railPending, (s) => {
    const waiting = railPendingOf(s)
    return waiting === undefined ? undefined : waiting !== false
  })
}

/** The last read failed: pending above means unknown, not a registration on its way. */
export function useSponsoredRailReadFailed(): boolean {
  return useStore(useSession().railPending, (s) => {
    const waiting = railPendingOf(s)
    return !!waiting && waiting.pending === "read-error"
  })
}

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
