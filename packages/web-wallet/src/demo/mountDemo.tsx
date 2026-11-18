import { useState } from "react"
import { createRoot } from "react-dom/client"
import { ActivationSteps, DepositHero } from "../features/onboarding/ActivationHome/ActivationCard"
import copy from "../features/onboarding/ActivationHome/ActivationHome.copy"
import { activationSteps } from "../features/onboarding/activationSteps"
import { fmt } from "../lib/fmt"
import DemoWallet, { DemoShell } from "./DemoWallet"
import demoCopy from "./DemoWallet.copy"

function SignupFixture() {
  const [notice, setNotice] = useState(false)
  const deposit = fmt(copy.depositPitch, { amount: "$1" })
  return (
    <DemoShell owner="@system-port">
      <ActivationSteps
        testId="activation-home"
        tag="system-port"
        steps={activationSteps({ account: true, deposited: false })}
        detail={{ passkey: copy.passkeyPitch, deposit }}
        current={
          <DepositHero
            body={deposit}
            amount="$1"
            note={demoCopy.reservation}
            explore
            onDeposit={() => setNotice(true)}
          />
        }
      />
      {notice && <p role="status">{demoCopy.noDeposits}</p>}
    </DemoShell>
  )
}

function DemoEntry() {
  const [signup, setSignup] = useState(location.pathname === "/demo-signup")
  return signup ? (
    <SignupFixture />
  ) : (
    <DemoWallet
      onExit={() => {
        if (location.hash === "#from-signup" && history.length > 1) {
          history.back()
        } else {
          history.replaceState(null, "", "/demo-signup")
          setSignup(true)
        }
      }}
    />
  )
}

export function mountDemo() {
  createRoot(document.getElementById("root")!).render(<DemoEntry />)
}
