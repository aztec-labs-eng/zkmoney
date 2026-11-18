import { lazy, Suspense, useState } from "react"
import { createRoot } from "react-dom/client"
import { ActivationSteps, DepositHero } from "../features/onboarding/ActivationHome/ActivationCard"
import copy from "../features/onboarding/ActivationHome/ActivationHome.copy"
import { activationSteps } from "../features/onboarding/activationSteps"
import { fmt } from "../lib/fmt"
import { SignupFixtureShell } from "./SignupFixtureShell"
import { isPracticeWallet } from "../platform/practiceMode"
import demoCopy from "./DemoWallet.copy"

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
            explore
            onDeposit={() => setNotice(true)}
          />
        }
      />
      {notice && <p role="status">{demoCopy.noDeposits}</p>}
    </SignupFixtureShell>
  )
}

const PracticeWallet = lazy(() =>
  import("./PracticeWallet").then(({ PracticeWallet }) => ({ default: PracticeWallet })),
)

export function mountDemo() {
  createRoot(document.getElementById("root")!).render(
    isPracticeWallet ? (
      <Suspense fallback={demoCopy.loading}>
        <PracticeWallet />
      </Suspense>
    ) : (
      <SignupFixture />
    ),
  )
}
