/** The session's registration broadcasts: front-core's executor over this page's keys and reads. */
import {
  createRegistrationBroadcaster,
  registrationBroadcastExecutor,
  registrationBroadcastSeen,
  type AccountRecord,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type RegistrationBroadcasterDeps,
  type RegistrationPayloadDeps,
  type RegistrationPayloads,
  type Service,
} from "@obsidion/front-core"
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { reportShortAsk } from "../../config/registrationAsks"
import type { SponsorParts } from "../../session/session"
import { claimSponsorContext } from "../registration/claimSponsorship"
import { buildRetrySignDeps } from "../registration/registrationDeps"
import { unlockedSessionKeys } from "../registration/registrationResume"
import {
  buildWebDetectionDeps,
  knownRegistrations,
  type DetectionStores,
} from "../registration/webRegistration"

export type { RegistrationPayloads }

/** What a session's registration broadcasts read: the payloads it signed, and its stores. */
export interface RegistrationBroadcastStores extends DetectionStores, SponsorParts {
  registrationPayloads: RegistrationPayloads
  accountRecord: Pick<AccountRecord, "get"> | null
}

/** What picks a registration's payload on this page: its unlocked keys and resume reads. */
export function registrationPayloadDeps(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  session: RegistrationBroadcastStores,
): RegistrationPayloadDeps {
  return {
    registrationPayloads: session.registrationPayloads,
    registrations: session.registrations,
    unlocked: async () => {
      const keys = await unlockedSessionKeys(session, wallet)
      if (!keys) return undefined
      return {
        account: keys.account,
        signDeps: (record) =>
          buildRetrySignDeps(
            session.signup.grantToken(record.tag),
            keys,
            session.page,
            wallet.networkId,
            session.sipaDeposits,
            session.accountRecord,
          ),
      }
    },
    resumeDeps: () => buildWebDetectionDeps(config, session),
    reportSchedule: reportShortAsk,
    now: () => Date.now(),
  }
}

/** What sends `account`'s registration broadcast on this page: its NameClaims, L1 and sponsor. */
export function registrationBroadcasterDeps(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  contractService: ContractService,
  handle: string,
  session: SponsorParts,
): RegistrationBroadcasterDeps {
  const { config, chain } = session.page
  return {
    wallet,
    account,
    contractService,
    handle,
    page: { config, chain, client: () => l1PublicClient(config) },
    nameClaims: session.nameClaims,
    sponsor: (railName) =>
      claimSponsorContext({ session, wallet, account, contractService }, railName),
  }
}

export function registrationExecutor(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  session: RegistrationBroadcastStores,
  contractService: Service<ContractService>,
): BroadcastExecutor<BroadcastJobOf<"registration">> {
  return registrationBroadcastExecutor({
    ...registrationPayloadDeps(wallet, config, session),
    registrations: session.registrations,
    records: () => knownRegistrations(session.registrations),
    broadcastSeen: (record, sinceBlock) =>
      registrationBroadcastSeen(session.sipaDeposits, record, session.page, wallet, sinceBlock),
    broadcaster: async (account, handle) =>
      createRegistrationBroadcaster(
        registrationBroadcasterDeps(
          wallet,
          account,
          await contractService.ready(),
          handle,
          session,
        ),
      ),
  })
}
