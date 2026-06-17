import React from "react"

import { PaymentLandingScreen } from "../../src/components/PaymentLandingScreen"

// The "Receive" tab (Figma "Receive money"). Same shared contact-picker
// landing as Send, framed for receiving: "Receive money" title + an "Other ways
// to receive" section (From an Ethereum address · Via payment link). Tapping a
// contact opens their chat (Request / Send), identical to the Send flow.
export default function ReceiveTab() {
  return <PaymentLandingScreen variant="receive" />
}
