import { useEffect, useState } from "react"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { CoinRing } from "../components/CoinRing"
import { arrivedViaInvite } from "../invites"
import { PRIVACY_POLICY_URL, TERMS_URL } from "../links"
import { arrivalMark } from "../lib/escapeMark"
import { pingOncePerVisit } from "../lib/metrics"
import { devRefusalParam } from "../mocks"
import { openWalletSignIn } from "../registration/walletHandoff"
import { trafficSource } from "../lib/trafficSource"
import { Register } from "./Register"

/** The landing page's Sign in pill and link: an existing account goes to the wallet's sign-in. */
function signIn() {
  openWalletSignIn("landing")
}

export function Landing() {
  const [picking, setPicking] = useState(devRefusalParam !== null)
  useEffect(() => {
    pingOncePerVisit("campaign_landing_view", {
      source: trafficSource(),
      page: arrivedViaInvite() ? "invite" : "landing",
      ...arrivalMark(),
    })
  }, [])

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <CoinRing
        className="lcw-landing__coins"
        sizes="(max-width: 767px) 1004px, (max-width: 1023px) 60vw, 78.44vw"
      />
      <LandingHeader onSignIn={signIn} />
      <main className="lcw-landing__content">
        <div className="lcw-landing__text">
          <h1 className="lcw-landing__headline">Your money, private by default</h1>
          <p className="lcw-landing__subhead">
            Join zk.money by choosing your private payments tag.
          </p>
          <div className="lcw-landing__cta">
            <GradientButton onClick={() => setPicking(true)}>Choose your tag</GradientButton>
            <p className="lcw-landing__microcopy">
              Already have an account?{" "}
              <button className="lcw-landing__signin" onClick={signIn}>
                Sign in
              </button>
            </p>
          </div>
        </div>
        <p className="lcw-landing__terms">
          <a href={TERMS_URL} target="_blank" rel="noreferrer">
            TERMS AND CONDITIONS
          </a>
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer">
            PRIVACY POLICY
          </a>
        </p>
      </main>
      {picking && <Register onClose={() => setPicking(false)} />}
    </div>
  )
}
