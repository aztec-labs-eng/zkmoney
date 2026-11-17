import { claimRecord, useStore, type RegistrationTerms } from "@obsidion/front-core"
import { useSession } from "../../session/session"

export function useRegistrationTerms(
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  return useStore(
    useSession().registrations.view,
    (view) => claimRecord(view.records, account, tag)?.terms ?? null,
  )
}
