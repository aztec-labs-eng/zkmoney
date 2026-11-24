/**
 * `/d/<code>[?amount=<dollars>]`, a donation link. A visitor sees the page and is sent to log in
 * or sign up, coming back to `/d/<code>/give`, where an unlocked account donates.
 */
import { useState } from "react"
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { wholeDollars } from "@obsidion/wallet-features/donate/donationAmounts"
import { enteredIdentity } from "../../../session/account"
import { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { DonateScreen } from "../DonateScreen/DonateScreen"
import { DonationLookup } from "../DonationLookup/DonationLookup"

function givePath(code: string, dollars?: bigint): string {
  return `/d/${code}/give${dollars ? `?amount=${dollars}` : ""}`
}

export function DonateLanding() {
  const { code = "" } = useParams()
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const session = useSession()
  const entered = enteredIdentity(
    useStore(session.identity),
    useStore(session.device).passkeyMap,
    session.page.config.rpId,
  )
  const [signup, setSignup] = useState(false)

  // Signup returns to the give route itself once the account exists.
  if (signup)
    return (
      <InvitationChrome page={session.page}>
        <Outlet />
      </InvitationChrome>
    )
  if (entered !== null)
    return <Navigate to={givePath(code, wholeDollars(search.get("amount")))} replace />
  return (
    <DonationLookup>
      {(found) => (
        <DonateScreen
          {...found}
          visitor={{
            onLogIn: (dollars) => navigate("/enter", { state: { next: givePath(code, dollars) } }),
            onCreate: (dollars) => {
              setSignup(true)
              navigate(
                { pathname, search: `?amount=${dollars}` },
                { replace: true, state: { next: givePath(code, dollars) } },
              )
            },
          }}
        />
      )}
    </DonationLookup>
  )
}
