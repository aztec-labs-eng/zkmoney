import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import { Card, ScreenNavBar, Spinner } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { OnboardingLayout } from "../../ui/OnboardingLayout"
import { stashClaimLink } from "./claimStash"
import { rememberLink } from "./linkRecords"
import { PaylinkVisitorScreen } from "./PaylinkVisitorScreen"
import { SplitLinkScreen } from "./SplitLinkScreen"
import { decodeLink, emitLinkOpened, type ViewLinkDeps } from "./sponsoredPaylink"
import { watchLink } from "./linkStatus"
import type { PaymentLink } from "./types"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

/**
 * `/link#fragment`. A pot is a shared balance plus signing rather than a claim, so it has its own
 * screen; everything else falls through to the visitor view below.
 */
export function LinkViewScreen() {
  const location = useLocation()
  // Route by the fragment's pinned flavor int — cheap and decode-tolerant: a malformed fragment
  // falls through to the normal decode-error path.
  const rawFragment = location.hash.replace(/^#/, "")
  const isPot = useMemo(() => {
    try {
      return decodeLink(rawFragment).flavor === "split"
    } catch {
      return false
    }
  }, [rawFragment])
  if (isPot) return <SplitLinkScreen fragment={rawFragment} />
  return <DirectOrEmailLinkView />
}

/**
 * A signed-in browser claims on Home (ClaimLinkModal), the link's creator included — a creator's
 * recoveries live on the row's detail sheet. No account: the signup page with the amount above it.
 * Only a fragment that does not decode renders here.
 */
function DirectOrEmailLinkView() {
  const navigate = useNavigate()
  const location = useLocation()
  const { obsidionWallet, rollupAddress } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const fragment = location.hash.replace(/^#/, "")

  const decoded = useMemo(() => {
    try {
      return fragment ? decodeLink(fragment) : null
    } catch {
      return null
    }
  }, [fragment])
  // Pinned to this mount: the signup wizard writing an identity must not unmount itself.
  const [visitor] = useState(() => !loadOnboardedIdentity())
  const handoff = !visitor && decoded !== null

  // A link this browser has opened belongs on the Groups & Links surface, claimed here or not.
  useEffect(() => {
    if (!decoded) return
    rememberLink(accountLocalStorage, {
      fragment,
      flavor: decoded.flavor,
      role: "opened",
      detail: `$${decoded.amount}`,
    })
  }, [decoded, fragment])

  useEffect(() => {
    if (!handoff) return
    stashClaimLink(fragment)
    navigate("/", { replace: true })
  }, [handoff, fragment, navigate])

  // Claim-funnel top for the visitor page; a handoff mount stays silent — useClaimLinkFlow emits.
  const openedFragment = useRef<string>(undefined)
  useEffect(() => {
    if (handoff || !decoded || !rollupAddress || openedFragment.current === fragment) return
    openedFragment.current = fragment
    emitLinkOpened(rollupAddress, fragment)
  }, [handoff, decoded, fragment, rollupAddress])

  // Status needs only wallet + contracts, no passkey: the visitor page says when the link is
  // already claimed.
  const statusDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService ? { wallet: obsidionWallet, contractService } : undefined,
    [obsidionWallet, contractService],
  )
  const [status, setStatus] = useState<PaymentLink | null>(null)
  // Settled either way: the visitor page's voucher read waits on it, and a failed check must not
  // hold that read forever.
  const [statusSettled, setStatusSettled] = useState(false)
  useEffect(() => {
    if (handoff || !decoded || !statusDeps) return
    setStatusSettled(false)
    return watchLink(
      statusDeps,
      fragment,
      setStatus,
      // Transport failures keep the decoded view but tell the user the status is unverified.
      (e: unknown) => {
        showReportableError(e, "paylink:status", {
          message: `Could not check the link's status: ${
            e instanceof Error ? e.message : String(e)
          }`,
        })
      },
      () => setStatusSettled(true),
    )
  }, [handoff, decoded, statusDeps, fragment])

  if (handoff) {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: 48 }}>
        <Spinner size={20} />
      </div>
    )
  }

  const link = status?.fragment === fragment ? status : decoded
  if (link) return <PaylinkVisitorScreen link={link} statusSettled={statusSettled} />

  return (
    <OnboardingLayout>
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Payment link" onLeading={() => navigate("/")} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            This link is malformed or incomplete — check that the full URL was copied.
          </div>
        </Card>
      </div>
    </OnboardingLayout>
  )
}
