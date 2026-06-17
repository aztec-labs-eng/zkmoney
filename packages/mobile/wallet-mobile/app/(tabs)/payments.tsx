import React from "react"

import { PaymentLandingScreen } from "../../src/components/PaymentLandingScreen"

// The "Send" tab. Shows the shared contact-picker landing ("New payment"). A
// dedicated Send-money frame lands in a later milestone — until then this is
// the existing flow. Also the target of the cross-tab deep-links (QR scan
// `?openTag`, tx-detail → chat `?openContactId`).
export default function PaymentsTab() {
  return <PaymentLandingScreen variant="send" />
}
