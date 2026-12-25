/**
 * Whether the sponsored rail can carry a subscribe for this account yet, and why not when it cannot.
 *
 * This answers readiness, not billability: it asks whether this account can ride the sponsored rail
 * at all, and it supplies no operation calls, so it cannot say that any particular batch will be
 * paid for. The route gate uses it to hold flows that would only be refused on chain, and the
 * upgrade to tell an account still being set up on this version. The withdraw screen takes how many
 * messages a ready rail carries.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  DEFAULT_CONTRACTS,
  RAIL_REGISTERED,
  sponsoredWithdrawalCapacity,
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

/** The account can ride the rail: it holds a subscription note, or its registration message is ready. */
export interface RailReady {
  pending: false
  /**
   * How many messages one sponsored withdrawal carries, for a screen to quote. The rail is read once,
   * so it can go stale: a withdrawal reads its own before it is signed.
   */
  withdrawalCapacity: number
}

/** Whether this account can ride the sponsored rail, and why not when it cannot. */
export type RailAnswer = RegistrationPending | RailReady

/** The deployment's token, whose class says whether it burns several messages in one call. */
async function tokenArtifact({
  session,
  contractService,
}: ClaimSponsorDeps): Promise<ContractArtifact> {
  const { l2Token } = await session.page.chain.oxideTuple.read()
  const address = AztecAddress.fromStringUnsafe(l2Token)
  return contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken, address)
}

/**
 * The rail's answer for this account. A read that cannot answer is `read-error`, which blocks the
 * route and is re-asked on the same timer, so an outage never reads as ready. A token that cannot be
 * read leaves the rail ready, for the one message every rail carries.
 */
export async function sponsoredRailPending(deps: ClaimSponsorDeps): Promise<RailAnswer> {
  const token = bestEffort("unknown", tokenArtifact(deps))
  try {
    const { policy } = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
    const artifact = await token
    return {
      pending: false,
      withdrawalCapacity: artifact ? sponsoredWithdrawalCapacity(policy, artifact) : 1,
    }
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
export type RailQuery = ReadonlyStore<QueryState<RailAnswer>>

/** Why the `sponsoredRail` query last held the account. */
export const railPendingOf = (s: QueryState<RailAnswer>): RailPending =>
  s.status === "ready" ? s.value.pending && s.value : undefined

/** How many messages the ready rail carries; undefined while it is unread or cannot be ridden. */
export const railCapacityOf = (s: QueryState<RailAnswer>): number | undefined =>
  s.status === "ready" && s.value.pending === false ? s.value.withdrawalCapacity : undefined

const RAIL_RECHECK_MS = 12_000

/**
 * The read runs a ClaimFPC utility, which syncs its notes on the PXE's one queue: the balance first,
 * and the deposit replay that settles it, for a bounded while.
 */
const RAIL_AFTER: After = { firstBalance: true, depositsReplayed: 10_000 }

/**
 * The one reader of whether the account can ride the sponsored rail: the route gate and the upgrade
 * subscribe to it. It reads once the balance has settled, or its waits run out. Asked again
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
    milestones: Pick<Milestones, "passed">
  },
  rail = { read: sponsoredRailPending, imported: waitForRegistrationMessage },
): QueryEntry<RailAnswer> {
  return session.page.query<[], RailAnswer, typeof needs>("sponsoredRail", {
    needs,
    when: session.milestones.passed(RAIL_AFTER),
    async load(signal, { wallet, account, contractService }) {
      const read = () =>
        within(rail.read({ session, wallet, account, contractService }), "sponsoredRail", {
          signal,
        })
      const waiting = await read()
      if (waiting.pending !== "import") return waiting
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
    final: ({ pending }) => pending === false,
  })()
}
