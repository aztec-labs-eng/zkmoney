import { useSession, useStore } from "@obsidion/front-core/react"
import { enteredIdentity } from "../../session/account"

/** Whether the drawn tag is still a draft: it stays hidden until the passkey is made. */
export function useTagUnpicked(): boolean {
  const { identity, device, signup, page } = useSession()
  const draft = useStore(signup.state, (s) => s.drawnOffer)
  const entered = enteredIdentity(useStore(identity), useStore(device).passkeyMap, page.config.rpId)
  return draft !== undefined && entered === null
}
