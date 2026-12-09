import { HighGasNotice, HighL2FeeNotice } from "../../fees/HighGasNotice/HighGasNotice"
import { LostRegistrationNoticeCard } from "../LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { RegisterNameCard } from "../SecureNameNoticeCard/SecureNameNoticeCard"

/**
 * The notices above a landing page: fees, a lost registration and the ask for a name. While the
 * name claim is pending the page shows the activation below them instead of its own content, and
 * the activation goes the moment the content shows, so the two are never on screen together.
 */
export function LandingNotices() {
  return (
    <>
      <HighL2FeeNotice />
      <HighGasNotice />
      <LostRegistrationNoticeCard />
      <RegisterNameCard />
    </>
  )
}
