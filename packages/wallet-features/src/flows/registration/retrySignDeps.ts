import {
  buildRetrySignDeps,
  type OnboardingKeys,
  type OxideSignDeps,
  type PendingRegistrationRecord,
} from "@obsidion/front-core/headless"

type Built = Parameters<typeof buildRetrySignDeps>

export interface RetrySignSession {
  signup: { grantToken(tag: string): string | undefined }
  page: Built[2]
  sipaDeposits: Built[4]
  accountRecord: Built[5]
  device: Built[6]
}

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
