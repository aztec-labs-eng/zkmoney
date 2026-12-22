import type {
  ReadonlyStore,
  Session,
  SignupStash,
  WalletPlatform,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { tagUnpicked } from "../../onboarding/tagUnpicked"

type TagSession = Pick<Session, "identity"> & {
  device: ReadonlyStore<{ passkeyMap: string | null }>
  signup: Pick<SignupStash, "state">
  page: { config: { rpId: string }; platform: Pick<WalletPlatform, "session"> }
}

export function useTagUnpicked({ identity, device, signup, page }: TagSession): boolean {
  const draft = useStore(signup.state, (s) => s.drawnOffer)
  const entered = page.platform.session.enteredIdentity(
    useStore(identity),
    useStore(device).passkeyMap,
    page.config.rpId,
  )
  return tagUnpicked(draft, entered)
}
