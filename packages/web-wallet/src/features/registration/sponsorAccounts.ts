/**
 * The page's sponsor accounts: front-core's fee-payer rule (`sponsorAccounts`) over this browser's
 * auth service, with a changed session refused as the page's `SessionChangedError`.
 */
import {
  createKeyedTurn,
  holdsSubscription,
  singleKeyAccount as registerSingleKeyAccount,
  sponsorAccounts,
  type KeyedTurn,
  type SponsorRecord,
  type SponsorSession,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import type { SponsorAccountsResolver } from "./claimSponsorship"

const sessionChanged = () => new SessionChangedError()

/** front-core's `singleKeyAccount`, refusing a session that changed on the way as `SessionChangedError`. */
export const singleKeyAccount = (
  deps: Omit<Parameters<typeof registerSingleKeyAccount>[0], "sessionChanged">,
  record: SponsorRecord,
  passkey: string,
  mode?: "held" | "sign",
): Promise<ObsidionAccount> =>
  registerSingleKeyAccount({ ...deps, sessionChanged }, record, passkey, mode)

/** The page's sponsor accounts: who pays a batch, and the registrations behind the answer. */
export interface PageSponsors {
  accounts: SponsorAccountsResolver
  /** One registration at a time per address. Not the registration turn: a registration session
   *  resolves its payer from inside that turn. */
  registering: KeyedTurn
}

/** The page's auth service over the context's own note read. */
export function pageSponsors(auth: SponsorSession): PageSponsors {
  const registering = createKeyedTurn()
  return {
    registering,
    accounts: (deps, sponsor) =>
      sponsorAccounts(
        {
          wallet: deps.wallet,
          session: auth,
          registering,
          sessionChanged,
          holdsSubscription: (account) =>
            holdsSubscription(
              { subscriptionChecks: deps.session.subscriptionChecks, wallet: deps.wallet },
              sponsor,
              account,
            ),
        },
        deps.account,
        sponsor,
      ),
  }
}
