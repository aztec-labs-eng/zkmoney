import { useEffect, useState } from "react"
import coinsHero from "../assets/hero-coin-stack.webp"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { Spinner } from "../components/Modal"
import { SignInFlow } from "../flows/SignInFlow"
import { arrivedViaInvite } from "../invites"
import { pingOncePerVisit } from "../lib/metrics"
import { trafficSource } from "../lib/trafficSource"
import { Register } from "./Register"

/** Shown while the boot session check (state/app.tsx) confirms a restored session. */
export function SigningIn() {
  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <LandingHeader />
      <div className="lcw-signing-in">
        <Spinner size={40} />
        <p>Signing you in&hellip;</p>
      </div>
    </div>
  )
}

export function Landing() {
  const [picking, setPicking] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  useEffect(() => {
    pingOncePerVisit("campaign_landing_view", {
      source: trafficSource(),
      page: arrivedViaInvite() ? "invite" : "landing",
    })
  }, [])

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <img className="lcw-landing__coins" src={coinsHero} alt="" />
      <LandingHeader onSignIn={() => setSigningIn(true)} />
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
              <button className="lcw-landing__signin" onClick={() => setSigningIn(true)}>
                Sign in
              </button>
            </p>
          </div>
        </div>
        <p className="lcw-landing__terms">
          <a href="/terms">TERMS AND CONDITIONS</a>
          <a href="/privacy">PRIVACY POLICY</a>
        </p>
      </main>
      {picking && (
        <Register
          onClose={() => setPicking(false)}
          onSignIn={() => {
            setPicking(false)
            setSigningIn(true)
          }}
        />
      )}
      {signingIn && <SignInFlow onClose={() => setSigningIn(false)} />}
    </div>
  )
}
