import { useState } from "react"
import {
  OnboardingScreen,
  type OnboardingScreenProps,
} from "../onboarding/OnboardingScreen/OnboardingScreen"
import { pendingTicketRegistration } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { usePaylinkKit } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { useSession, useSessionKey } from "../../session/session"
import { Opened } from "../parts/useScreenFlow"

export function PaylinkOnboardingScreen(props: Omit<OnboardingScreenProps, "paylinkKit">) {
  const kit = usePaylinkKit(useSession())
  return <OnboardingScreen {...props} paylinkKit={kit} />
}

export function ClaimRoute() {
  const session = useSession()
  const sessionKey = useSessionKey()
  const [ticketFunded] = useState(() => pendingTicketRegistration(session))
  return (
    <>
      {ticketFunded ? <PaylinkOnboardingScreen /> : <OnboardingScreen />}
      {ticketFunded && <Opened key={sessionKey} fire={() => session.assetsWanted.set(true)} />}
    </>
  )
}
