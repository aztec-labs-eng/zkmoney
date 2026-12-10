import { useCallback } from "react"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSession } from "../../session/session"
import { useOpenDeposit } from "../registration/useOpenDeposit"

/**
 * Runs an action only an activated account can take, such as a request or a new contact. Until the
 * tag is claimed it opens the deposit instead, which activates the account.
 */
export function useActivationFirst(): (run: () => void) => void {
  const pending = useNameClaimPending(useSession())
  const openDeposit = useOpenDeposit()
  return useCallback((run: () => void) => (pending ? openDeposit() : run()), [pending, openDeposit])
}
