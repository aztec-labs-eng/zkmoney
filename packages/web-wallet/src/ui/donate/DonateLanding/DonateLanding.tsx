import { useState } from "react"
import { Navigate, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { wholeDollars } from "@obsidion/wallet-features/donate/donationAmounts"
import { walletInAppUpFront } from "../../../platform/auth/inAppUpFront"
import { enteredIdentity } from "../../../session/account"
import { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { DonateScreen } from "../DonateScreen/DonateScreen"
import { DonationLookup } from "../DonationLookup/DonationLookup"

function withAmount(search: URLSearchParams, dollars?: bigint): string {
  const query = new URLSearchParams(search)
  if (dollars) query.set("amount", String(dollars))
  else query.delete("amount")
  return `?${query}`
}

export function DonateLanding() {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const session = useSession()
  const device = useStore(session.device)
  const entered = enteredIdentity(
    useStore(session.identity),
    device.passkeyMap,
    session.page.config.rpId,
  )
  const [signup, setSignup] = useState(false)

  if (signup)
    return (
      <InvitationChrome page={session.page}>
        <Outlet />
      </InvitationChrome>
    )
  if (entered !== null)
    return (
      <Navigate to={`/d/give${withAmount(search, wholeDollars(search.get("amount")))}`} replace />
    )
  return (
    <DonationLookup>
      {(found) => (
        <DonateScreen
          {...found}
          visitor={{
            inApp: walletInAppUpFront(device, session.page.config.rpId),
            onLogIn: (dollars) =>
              navigate("/enter", { state: { next: `/d/give${withAmount(search, dollars)}` } }),
            onCreate: (dollars) => {
              setSignup(true)
              const query = withAmount(search, dollars)
              navigate(
                { pathname, search: query },
                { replace: true, state: { next: `/d/give${query}` } },
              )
            },
          }}
        />
      )}
    </DonationLookup>
  )
}
