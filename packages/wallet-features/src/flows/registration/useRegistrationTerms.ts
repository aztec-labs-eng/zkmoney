import { claimRecord, type RegistrationTerms, type Session } from "@zkmoney/front-core/headless"
import { useStore } from "@zkmoney/front-core/react"

export function useRegistrationTerms(
  { registrations }: Pick<Session, "registrations">,
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  return useStore(
    registrations.view,
    (view) => claimRecord(view.records, account, tag)?.terms ?? null,
  )
}
