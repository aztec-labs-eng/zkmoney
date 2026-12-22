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

export type RailPending = RegistrationPending | false | undefined

export type RailQuery = ReadonlyStore<QueryState<RegistrationPending | false>>

export const railPendingOf = (s: QueryState<RegistrationPending | false>): RailPending =>
  s.status === "ready" ? s.value : undefined

const RAIL_RECHECK_MS = 12_000

const RAIL_AFTER: After = { firstBalance: true, depositsReplayed: 10_000 }

export function sponsoredRail(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  session: ClaimSponsorDeps["session"] & {
    page: { query: QueryFactory }
    milestones: Pick<Milestones, "passed">
  },
  rail = { read: sponsoredRailPending, imported: waitForRegistrationMessage },
): QueryEntry<RegistrationPending | false> {
  return session.page.query<[], RegistrationPending | false, typeof needs>("sponsoredRail", {
    needs,
    when: session.milestones.passed(RAIL_AFTER),
    async load(signal, { wallet, account, contractService }) {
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
