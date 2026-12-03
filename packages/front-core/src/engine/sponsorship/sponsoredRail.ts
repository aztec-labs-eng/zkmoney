/**
 * Whether the sponsored rail can carry a subscribe for this account yet, and why not when it cannot.
 *
 * This answers readiness, not billability: it asks whether this account can ride the sponsored rail
 * at all, and it supplies no operation calls, so it cannot say that any particular batch will be
 * paid for. The route gate uses it to hold flows that would only be refused on chain, and the
 * upgrade to tell an account still being set up on this version.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  RAIL_REGISTERED,
  waitForRegistrationMessage,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { After, Milestones } from "../runtime/milestones"
import type { QueryEntry, QueryFactory, QueryState } from "../runtime/query"
import { within } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import type { ReadonlyStore } from "../store/store"
import type { ClaimSponsorDeps } from "./claimSponsorship"
import type { RegistrationPending } from "./registrationRail"

/**
 * Why this account cannot ride the sponsored rail yet, or false when it can: it holds a subscription
 * note, or its registration message is ready. A read that cannot answer is `read-error`, which
 * blocks the route and is re-asked on the same timer, so an outage never reads as ready.
 */
export async function sponsoredRailPending(
  deps: ClaimSponsorDeps,
): Promise<RegistrationPending | false> {
  try {
    await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
    return false
  } catch (error) {
    if (!(error instanceof WalletError && error.code === "registration.pending"))
      return { pending: "read-error" }
    const { pending, messageHash } = error.data!
    return pending === "import"
      ? { pending, messageHash: Fr.fromString(messageHash) }
      : { pending: pending as "message" | "read-error" }
  }
}

/** Why the account last could not ride the sponsored rail; false when it can, undefined unread. */
export type RailPending = RegistrationPending | false | undefined

/** The `sponsoredRail` query; a visitor's is never read. */
export type RailQuery = ReadonlyStore<QueryState<RegistrationPending | false>>

/** The last answer of the `sponsoredRail` query. */
export const railPendingOf = (s: QueryState<RegistrationPending | false>): RailPending =>
  s.status === "ready" ? s.value : undefined

const RAIL_RECHECK_MS = 12_000

/**
 * The read runs a ClaimFPC utility, which syncs its notes on the PXE's one queue: the balance first,
 * and the deposit replay that settles it, for a bounded while.
 */
const RAIL_AFTER: After = { firstBalance: true, depositsReplayed: 10_000 }

/**
 * The one reader of whether the account can ride the sponsored rail: the route gate and the upgrade
 * subscribe to it. It first reads once the balance has settled, or its waits run out. Asked again
 * while pending and subscribed, so a held screen opens on its own; a message the rollup has yet to
 * import is waited on through the node, then asked again.
 */
export function sponsoredRail(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  session: ClaimSponsorDeps["session"] & {
    page: { query: QueryFactory }
    milestones: Pick<Milestones, "after">
  },
  rail = { read: sponsoredRailPending, imported: waitForRegistrationMessage },
): QueryEntry<RegistrationPending | false> {
  return session.page.query<[], RegistrationPending | false>("sponsoredRail", {
    async load(signal) {
      const [wallet, account, contractService] = await Promise.all([
        needs.wallet.ready(signal),
        needs.account.ready(signal),
        needs.contractService.ready(signal),
      ])
      if (!(await session.milestones.after(RAIL_AFTER, signal)))
        throw new WalletError("aborted", "sponsoredRail aborted")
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
