import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  DEFAULT_CONTRACTS,
  RAIL_REGISTERED,
  sponsoredWithdrawalCapacity,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"
import type { Backoff, Service } from "../runtime/service"
import { derived } from "../store/store"
import type { ClaimSponsorDeps } from "./claimSponsorship"
import { railPendingOf, type RailQuery } from "./sponsoredRail"

/** The count for the sponsor and the token a withdrawal sent now would use. */
async function readCapacity(deps: ClaimSponsorDeps, signal: AbortSignal): Promise<number> {
  const { sponsors, chain } = deps.session.page
  const { policy } = await sponsors.context(deps, RAIL_REGISTERED)
  const { l2Token } = await chain.oxideTuple.read(signal)
  const artifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    AztecAddress.fromStringUnsafe(l2Token),
  )
  return sponsoredWithdrawalCapacity(policy, artifact)
}

const READ_MS = 12_000
const RECHECK_MS = 60_000
const RETRY: Backoff = { baseMs: 5_000, maxMs: RECHECK_MS }

/**
 * How many messages one sponsored withdrawal of the account carries, for a screen to quote. It is
 * read once the account can ride the rail, and again while a screen shows it: an account whose note
 * is on an older sponsor moves to the current one when its registration message lands there. A
 * withdrawal reads its own before it is signed, and a refused one refreshes this.
 */
export function withdrawalCapacity(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  session: ClaimSponsorDeps["session"] & { page: { query: QueryFactory } },
  railPending: RailQuery,
): QueryEntry<number> {
  return session.page.query<[], number, typeof needs>("withdrawalCapacity", {
    needs,
    when: derived([railPending], (rail) => railPendingOf(rail) === false),
    load: (signal, services) => {
      // Ends with the wait, so a slow sponsor read that answers late starts no token read.
      const attempt = new AbortController()
      return within(readCapacity({ session, ...services }, attempt.signal), "withdrawalCapacity", {
        signal,
        ms: READ_MS,
      }).finally(() => attempt.abort())
    },
    poll: RECHECK_MS,
    retry: RETRY,
  })()
}
