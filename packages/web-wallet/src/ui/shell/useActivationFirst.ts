import { useCallback } from "react"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSession } from "../../session/session"
import { useOpenDeposit } from "../registration/useOpenDeposit"

export function useActivationFirst(): (run: () => void) => void {
  const pending = useNameClaimPending(useSession())
  const openDeposit = useOpenDeposit()
  return useCallback((run: () => void) => (pending ? openDeposit() : run()), [pending, openDeposit])
}
