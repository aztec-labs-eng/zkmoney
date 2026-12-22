import { HighGasNotice, HighL2FeeNotice } from "../../fees/HighGasNotice/HighGasNotice"
import { LostRegistrationNoticeCard } from "../LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { RegisterNameCard } from "../SecureNameNoticeCard/SecureNameNoticeCard"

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
