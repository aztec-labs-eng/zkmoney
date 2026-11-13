import { HighGasNotice, HighL2FeeNotice } from "../../fees/HighGasNotice/HighGasNotice"
import { useNameClaimPending } from "../../registration/openRegistration"
import { ActivationHome } from "../ActivationHome/ActivationHome"
import { LostRegistrationNoticeCard } from "../LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { RegisterNameCard } from "../SecureNameNoticeCard/SecureNameNoticeCard"

/**
 * The notices above a landing page: fees, a lost registration, the activation progress and the
 * ask for a name. While the name claim is pending the page shows the activation in their place.
 */
export function LandingNotices() {
  const claimPending = useNameClaimPending()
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
