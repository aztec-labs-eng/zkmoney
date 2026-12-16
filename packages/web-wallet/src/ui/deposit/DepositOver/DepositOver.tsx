import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import { DepositScreen } from "../DepositScreen/DepositScreen"

/** The deposit modal that Deposit opens over whatever page is showing. */
export function DepositOver() {
  const { page } = useSession()
  const open = useStore(page.depositModal)
  if (!open) return null
  return <DepositScreen over={{ onClose: () => page.depositModal.set(false) }} />
}
