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
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { useStore } from "@obsidion/front-core/react"
import { enteredIdentity } from "../../../session/account"
import { useSession } from "../../../session/session"
import { BootSplash } from "../../../ui/PxeBoot"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import copy from "../donate.copy"
import { useDonationLink, type DonationLinkState } from "../donationLink"
import { DonateScreen, DonateVisitorScreen } from "../DonateScreen/DonateScreen"
import { amountParam } from "../DonateScreen/donateTransition"
import styles from "./DonateRoute.module.css"

/** Where an account donates on `code`, opening on `dollars`. */
export const donateGivePath = (code: string, dollars?: number) =>
  `/d/${code}/give${dollars ? `?amount=${dollars}` : ""}`

/** The public page: an entered identity goes on to give, a visitor sees the page. */
export function DonateLanding({ node }: { node: AztecNode }) {
  const { code = "" } = useParams()
  const [search] = useSearchParams()
  const amount = amountParam(search.get("amount"))
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const session = useSession()
  const entered = enteredIdentity(
    useStore(session.identity),
    useStore(session.device).passkeyMap,
    session.page.config.rpId,
  )
  const state = useDonationLink(code, node)
  const [signup, setSignup] = useState(false)

  // Signup returns to the give route itself once the account exists.
  if (signup)
    return (
      <InvitationChrome page={session.page}>
        <Outlet />
      </InvitationChrome>
    )
  if (entered !== null) return <Navigate to={donateGivePath(code, amount)} replace />
  if (state.status !== "ready") return <DonationLookup state={state} />
  return (
    <DonateVisitorScreen
      link={state.link}
      amount={amount}
      onLogIn={(dollars) => navigate("/enter", { state: { next: donateGivePath(code, dollars) } })}
      onCreate={(dollars) => {
        setSignup(true)
        navigate(
          { pathname, search: `?amount=${dollars}` },
          { replace: true, state: { next: donateGivePath(code, dollars) } },
        )
      }}
    />
  )
}

/** An unlocked account's page, behind the wallet's gates. */
export function DonateGive({ node }: { node: AztecNode }) {
  const { code = "" } = useParams()
  const [search] = useSearchParams()
  const state = useDonationLink(code, node)
  if (state.status !== "ready") return <DonationLookup state={state} />
  return <DonateScreen link={state.link} code={code} amount={amountParam(search.get("amount"))} />
}

function DonationLookup({ state }: { state: Exclude<DonationLinkState, { status: "ready" }> }) {
  if (state.status === "finding") return <BootSplash />
  return (
    <div className="ww-flow" data-testid="donate-unreadable">
      <p className={styles.unreadable}>{copy.unreadable}</p>
    </div>
  )
}
