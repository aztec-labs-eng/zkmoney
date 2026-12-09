import {
  buildRetrySignDeps,
  type OnboardingKeys,
  type OxideSignDeps,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"

type Built = Parameters<typeof buildRetrySignDeps>

/** The session parts a re-sign of a registration's claim reads. */
export interface RetrySignSession {
  signup: { grantToken(tag: string): string | undefined }
  page: Built[2]
  sipaDeposits: Built[4]
  accountRecord: Built[5]
  device: Built[6]
}

/** What the account's keys re-sign `record`'s claim with, under the tag's grant. */
export const retrySignDeps = (
  session: RetrySignSession,
  keys: OnboardingKeys,
  networkId: string,
  record: Pick<PendingRegistrationRecord, "tag">,
): Promise<OxideSignDeps> =>
  buildRetrySignDeps(
    session.signup.grantToken(record.tag),
    keys,
    session.page,
    networkId,
    session.sipaDeposits,
    session.accountRecord,
    session.device,
  )
