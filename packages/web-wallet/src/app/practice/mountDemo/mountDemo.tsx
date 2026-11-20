import { useState } from "react"
import { createRoot } from "react-dom/client"
import {
  ActivationSteps,
  DepositHero,
} from "../../../features/onboarding/ActivationHome/ActivationCard/ActivationCard"
import copy from "../../../features/onboarding/ActivationHome/ActivationHome.copy"
import { activationSteps } from "../../../features/onboarding/activationSteps"
import { fmt } from "../../../lib/fmt"
import { SignupFixtureShell } from "../SignupFixtureShell/SignupFixtureShell"
import { isPracticeWallet } from "../../../platform/practiceMode"
import demoCopy from "../DemoWallet.copy"

function SignupFixture() {
  const [notice, setNotice] = useState(false)
  const deposit = fmt(copy.depositPitch, { amount: "$1" })
  return (
    <SignupFixtureShell owner="@system-port">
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
            explore="fixture"
            onDeposit={() => setNotice(true)}
          />
        }
      />
      {notice && <p role="status">{demoCopy.noDeposits}</p>}
    </SignupFixtureShell>
  )
}

export async function mountDemo() {
  const root = createRoot(document.getElementById("root")!)
  if (!isPracticeWallet) return root.render(<SignupFixture />)
  root.render(demoCopy.loading)
  const { mountPracticeWallet } = await import("../PracticeWallet/PracticeWallet")
  await mountPracticeWallet(root)
}
