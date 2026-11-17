/**
 * Whether the sponsored rail can carry a subscribe for an account yet, and why not when it cannot.
 *
 * This answers readiness, not billability: it asks whether the account can ride the sponsored rail
 * at all, and it supplies no operation calls, so it cannot say that any particular batch will be
 * paid for. A front holds the flows that would only be refused on chain with it, and an upgrade
 * tells an account still being set up on this version.
 */
import { bestEffort } from "@obsidion/core/errors"
import {
  waitForRegistrationMessage,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { QueryEntry, QueryFactory, QueryState } from "../../engine/query"
import { within } from "../../engine/runtime"
import type { Service } from "../../engine/service"
import type { ReadonlyStore } from "../../engine/store"
import { RegistrationPendingError, type RegistrationPending } from "../../oxide/registrationGate"
import { accountRailSponsor, type AccountRailDeps } from "./accountRail"
import { RAIL_REGISTERED } from "./rails"

const RAIL_RECHECK_MS = 12_000

/**
 * Why the account cannot ride the sponsored rail yet, or false when it can: it holds a subscription
 * note, or its registration message is ready. A read that cannot answer is `read-error`, which
 * blocks the route and is re-asked on the same timer, so an outage never reads as ready.
 */
export async function sponsoredRailPending(
  rail: AccountRailDeps,
  sponsor = accountRailSponsor,
): Promise<RegistrationPending | false> {
  try {
    await sponsor(rail, RAIL_REGISTERED)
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
 * Whether the account still waits to ride the sponsored rail, from the `sponsoredRail` query;
 * undefined while it is unread. A `false` means the account can ride the rail, not that any given
 * batch is paid for.
 */
export const railWaits = (s: QueryState<RegistrationPending | false>): boolean | undefined => {
  const waiting = railPendingOf(s)
  return waiting === undefined ? undefined : waiting !== false
}

/** The account's services, ready, which a rail read runs over. */
export interface RailServices {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
}

/**
 * The one reader of whether the account can ride the sponsored rail. Asked again while pending and
 * subscribed, so a held screen opens on its own; a message the rollup has yet to import is waited
 * on through the node, then asked again.
 */
export function sponsoredRail(
  query: QueryFactory,
  needs: { [K in keyof RailServices]: Service<RailServices[K]> },
  rail: {
    /** The account's answer: `sponsoredRailPending` over the page's rail for it. */
    read(ready: RailServices): Promise<RegistrationPending | false>
    /** Resolves once the node holds the registration message; the SDK's wait by default. */
    imported?: typeof waitForRegistrationMessage
  },
): QueryEntry<RegistrationPending | false> {
  const imported = rail.imported ?? waitForRegistrationMessage
  return query<[], RegistrationPending | false>("sponsoredRail", {
    async load(signal) {
      const [wallet, account, contractService] = await Promise.all([
        needs.wallet.ready(signal),
        needs.account.ready(signal),
        needs.contractService.ready(signal),
      ])
      const read = () =>
        within(rail.read({ wallet, account, contractService }), "sponsoredRail", { signal })
      const waiting = await read()
      if (!waiting || waiting.pending !== "import") return waiting
      const timeoutSeconds = RAIL_RECHECK_MS / 1000
      const message = imported(wallet.node, waiting.messageHash, { timeoutSeconds }, wallet.pace)
      await bestEffort("timeout", within(message, "registration message", { signal }))
      return read()
    },
    poll: RAIL_RECHECK_MS,
    final: (waiting) => waiting === false,
  })()
}
