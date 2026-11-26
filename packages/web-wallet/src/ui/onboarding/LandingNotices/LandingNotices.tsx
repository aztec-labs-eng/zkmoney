import { HighGasNotice, HighL2FeeNotice } from "../../fees/HighGasNotice/HighGasNotice"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSession } from "../../../session/session"
import { ActivationHome } from "../ActivationHome/ActivationHome"
import { LostRegistrationNoticeCard } from "../LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { RegisterNameCard } from "../SecureNameNoticeCard/SecureNameNoticeCard"

/**
 * The notices above a landing page: fees, a lost registration, the activation progress and the
 * ask for a name. While the name claim is pending the page shows the activation in their place.
 */
export function LandingNotices() {
  const claimPending = useNameClaimPending(useSession())
  return (
    <>
      <HighL2FeeNotice />
      <HighGasNotice />
      <LostRegistrationNoticeCard />
      {!claimPending && <ActivationHome />}
      <RegisterNameCard />
    </>
  )
}
