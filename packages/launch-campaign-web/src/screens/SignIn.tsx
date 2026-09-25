import { useEffect, useState } from "react"
import iconUserSearch from "../assets/icon-user-search.svg"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { PRIVACY_POLICY_URL, TERMS_URL } from "../links"
import { CoinRing } from "../components/CoinRing"
import { pingOncePerVisit } from "../lib/metrics"
import { trafficSource } from "../lib/trafficSource"
import { openWalletEnter } from "../registration/handoff"
import { Register } from "./Register"

/**
 * Landing for a browser that has signed in before but holds no session. Sign in hands over to the
 * wallet, where the account lives (`openWalletEnter`); sign-up is the way out for someone who wants
 * a new tag. `claimTag` is the tag a reminder email's claim link named; the card shows it so the
 * reader knows which sign-in.
 */
export function SignIn({ claimTag }: { claimTag?: string }) {
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    pingOncePerVisit("campaign_signin_view", { source: trafficSource() })
  }, [])

  return (
    <div className="lcw-screen lcw-landing lcw-signin">
      <Backdrop />
      <CoinRing
        className="lcw-landing__coins"
        sizes="(max-width: 767px) 1004px, (max-width: 1023px) 60vw, 78.44vw"
      />
      <LandingHeader onSignIn={openWalletEnter} />
      <main className="lcw-landing__content">
        <div className="lcw-landing__text">
          <section className="lcw-signin__card" aria-labelledby="lcw-signin-title">
            <span className="lcw-sheet-form__badge">
              <img src={iconUserSearch} alt="" width={32} height={32} />
            </span>
            <h1 id="lcw-signin-title" className="lcw-signin__title">
              Welcome back
            </h1>
            {claimTag && (
              <p className="lcw-signin__claim">
                Sign in to claim <b>@{claimTag}</b>
              </p>
            )}
            <div className="lcw-sheet-form__actions">
              <GradientButton onClick={openWalletEnter}>Sign in</GradientButton>
            </div>
            <p className="lcw-sheet-form__alt">
              Don&rsquo;t have an account?{" "}
              <button
                type="button"
                className="lcw-textlink lcw-signin__signup"
                onClick={() => setPicking(true)}
              >
                Sign up
              </button>
            </p>
          </section>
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
      {picking && <Register onClose={() => setPicking(false)} onSignIn={openWalletEnter} />}
    </div>
  )
}
