import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
  PAYLINK_ALREADY_SPENT_MESSAGE,
  useAccountContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import {
  Card,
  CopyableLinkRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  StatusBadge,
} from "@obsidion/web-ds"
import { decodePaylinkInline, EmailMismatchError } from "@obsidion/sdk"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { failureCode, fireEvent } from "../../lib/analytics"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { useAsyncAction, useCopy, useProvingOutcome } from "../../ui/hooks"
import { StageProgress } from "../../ui/StageProgress"
import { ClaimToL1Modal } from "./ClaimToL1Modal"
import type { CreateStage, PaymentLink } from "./types"
import { emailClaimAvailable, obtainEmailClaimProof, type EmailClaimStage } from "./emailClaim"
import {
  claimSponsoredLink,
  creatorRowFor,
  decodeLink,
  emitLinkOpened,
  recoverSponsoredLink,
  type ViewLinkDeps,
} from "./sponsoredPaylink"
import { watchLink } from "./linkStatus"
import { usePolledChainSeconds } from "./chainTime"
import {
  formatClaimCountdown,
  isPaylinkNotYetClaimable,
  PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
  PAYLINK_WINDOW_MESSAGE,
} from "./claimWindow"
import { creatorLinkAction, type CreatorLinkAction } from "./creatorLinkActions"
import { OnboardingLayout } from "../../ui/OnboardingLayout"
import { stashClaimLink } from "./claimStash"
import { PaylinkVisitorScreen } from "./PaylinkVisitorScreen"
import { usePaylinkDeps } from "./usePaylinkDeps"

type ClaimStage = CreateStage | EmailClaimStage

const CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "building", label: "Reconstructing the link's escrow" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

/** Email flavor: Google sign-in + the zkJWT prove come before the claim itself. */
const EMAIL_CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "signing-in", label: "Signing in with Google" },
  { key: "proving-jwt", label: "Proving your email — this can take a minute" },
  ...CLAIM_STAGES,
]

/** Payment link detail (/link#fragment): amount, status, sponsored claim — or signup, with no account. */
export function LinkViewScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const { obsidionWallet, rollupAddress } = useAztecContext()
  const { obsidionAccount, accountExists, retryUnlock } = useAccountContext()
  const { contractService } = useContractServiceContext()

  /**
   * Nullifier status needs only wallet + contracts. Keep account/tokenService OUT of this memo so
   * unlock does not re-fire the claim check — status should already be known by sign-in time.
   */
  const statusDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService ? { wallet: obsidionWallet, contractService } : undefined,
    [obsidionWallet, contractService],
  )

  const claimDeps = usePaylinkDeps()

  const fragment = location.hash.replace(/^#/, "")
  const [link, setLink] = useState<PaymentLink | null>()
  const [phase, setPhase] = useState<"view" | "claiming" | "claimed" | "reclaiming" | "reclaimed">(
    "view",
  )
  const [stage, setStage] = useState<ClaimStage>()
  const [checking, setChecking] = useState(false)
  const { busy: signingIn, run: runSignIn } = useAsyncAction()
  const [creatorRow, setCreatorRow] = useState<Awaited<ReturnType<typeof creatorRowFor>>>(null)
  const [l1Open, setL1Open] = useState(false)
  const chainNow = usePolledChainSeconds(statusDeps?.wallet.node)
  const [failedOnce, setFailedOnce] = useState(false)
  const [reclaimFailedOnce, setReclaimFailedOnce] = useState(false)
  const { copied, copy } = useCopy()

  useProvingOutcome(phase === "claiming", "paylink-claim", stage)
  useProvingOutcome(phase === "reclaiming", "paylink-reclaim", stage)

  // inbound claims open ClaimLinkModal over Home. /link keeps this device's own created
  // links (cancel / reclaim). No account: the signup page below, pinned to this mount so the
  // wizard writing an identity cannot unmount itself and reveal the split claim layout.
  const [visitor] = useState(() => !loadOnboardedIdentity())
  const [handoff, setHandoff] = useState(() => {
    if (visitor || !fragment) return false
    try {
      decodeLink(fragment)
      return true
    } catch {
      return false
    }
  })
  useEffect(() => {
    if (!handoff) return
    let cancelled = false
    void creatorRowFor(fragment).then((row) => {
      if (cancelled) return
      if (row) {
        setHandoff(false)
        return
      }
      stashClaimLink(fragment)
      navigate("/", { replace: true })
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, fragment])

  // Claim-funnel top: once per mounted link, as soon as the network identity (part of the join
  // key) is known. Waits on nothing else — no PXE, no account. A handoff mount stays silent —
  // useClaimLinkFlow emits for the Home claim surface instead.
  const openedFragment = useRef<string>(undefined)
  useEffect(() => {
    if (handoff || !fragment || !rollupAddress || openedFragment.current === fragment) return
    openedFragment.current = fragment
    emitLinkOpened(rollupAddress, fragment)
  }, [handoff, fragment, rollupAddress])

  // `from_claimable` is packed in the escrow note (viewLink) and on this device's create row.
  const claimableFrom = link?.claimableFrom ?? creatorRow?.fromClaimable
  const notYetClaimable = isPaylinkNotYetClaimable(claimableFrom, chainNow)
  // Creator recoveries: Cancel inside the refund window, Reclaim after expiry. The window is
  // chain time — do not fall back to Date.now().
  const creatorAction =
    link?.status === "unclaimed" && creatorRow && chainNow != null
      ? creatorLinkAction(creatorRow, {
          nowSec: chainNow,
          liveStatus: "awaitingClaim",
          account: obsidionAccount?.getAddress().toString(),
        })
      : null
  const canRecover = !!creatorAction && !!claimDeps

  useEffect(() => {
    if (!fragment) {
      setLink(null)
      return
    }
    let cancelled = false
    // Show the amount immediately from the fragment; refine status via the paylink
    // nullifier once PXE is up (no passkey required).
    try {
      setLink(decodeLink(fragment))
    } catch {
      setLink(null)
      return
    }
    void creatorRowFor(fragment).then((r) => !cancelled && setCreatorRow(r))
    if (!statusDeps) {
      return () => {
        cancelled = true
      }
    }
    setChecking(true)
    const stop = watchLink(
      statusDeps,
      fragment,
      (l) => {
        setLink(l)
        setChecking(false)
      },
      // Transport failures keep the decoded view but tell the user the status is unverified
      // (viewLink only maps note-gone to "claimed").
      (e) => {
        setChecking(false)
        showReportableError(e, "paylink:status", {
          message: `Could not check the link's status: ${
            e instanceof Error ? e.message : String(e)
          }`,
        })
      },
    )
    return () => {
      cancelled = true
      stop()
    }
  }, [statusDeps, fragment])

  /**
   * Claiming needs the account key, and /link sits outside the wallet's unlock gate on purpose so a
   * visitor sees the amount first. A memory-lost MSK re-derives here from one passkey assertion; a
   * browser holding no account record at all goes through /enter, which returns to this link.
   */
  const signIn = () => {
    if (accountExists === false) {
      navigate("/enter", { state: { next: `/link#${fragment}` } })
      return
    }
    void runSignIn(async () => {
      await getAuthService().unlock()
      await retryUnlock()
    }, "paylink:signin")
  }

  const claim = async () => {
    if (isPaylinkNotYetClaimable(claimableFrom, chainNow)) return
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:claim",
      )
      return
    }
    const isEmail = link?.flavor === "email"
    if (failedOnce) fireEvent("retry_clicked", { flow: "paylink-claim" })
    setPhase("claiming")
    try {
      // Email flavor: Google sign-in (nonce-bound to this account) + the in-browser zkJWT
      // prove come first; the resulting proof rides the same sponsored claim batch.
      let zkProof
      if (isEmail) {
        const params = decodePaylinkInline(fragment)
        zkProof = await obtainEmailClaimProof(
          claimDeps.account.getAddress(),
          { ...params, email: params.email ?? link?.email },
          setStage,
        )
      }
      await claimSponsoredLink(claimDeps, fragment, setStage, zkProof)
      setPhase("claimed")
      setLink((l) => (l ? { ...l, status: "claimed" } : l))
    } catch (e) {
      if (e instanceof EmailMismatchError) {
        showErrorModal({ title: "Email mismatch", message: e.message, context: "paylink:claim" })
      } else if (isPaylinkWindowRevert(e)) {
        showErrorModal({
          title: "Not claimable yet",
          message: PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
          context: "paylink:claim",
        })
      } else {
        showReportableError(e, "paylink:claim")
        fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
        setFailedOnce(true)
      }
      setPhase("view")
    }
  }

  const recover = async (action: CreatorLinkAction) => {
    const tag = action === "reclaim" ? "paylink:reclaim" : "paylink:cancel"
    if (!claimDeps) {
      showReportableError(new Error("The wallet is still loading — try again in a moment"), tag)
      return
    }
    if (reclaimFailedOnce) fireEvent("retry_clicked", { flow: "paylink-reclaim" })
    setPhase("reclaiming")
    try {
      await recoverSponsoredLink(claimDeps, fragment, setStage)
      setPhase("reclaimed")
    } catch (e) {
      // A claim that beat the recovery spends the same nullifier; that revert has its own copy.
      if (isPaylinkAlreadySpentRevert(e)) {
        showErrorModal({
          title: "Already claimed",
          message: PAYLINK_ALREADY_SPENT_MESSAGE,
          context: tag,
        })
      } else if (isPaylinkWindowRevert(e)) {
        showErrorModal({ title: "Window closed", message: PAYLINK_WINDOW_MESSAGE, context: tag })
      } else {
        showReportableError(e, tag)
        // The already-spent revert is terminal (a claim won the race) — only genuine failures
        // arm the retry signal.
        setReclaimFailedOnce(true)
      }
      fireEvent("action_failed", { action: tag, code: failureCode(e) })
      setPhase("view")
    }
  }

  if (handoff) {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: 48 }}>
        <Spinner size={20} />
      </div>
    )
  }

  // No account: the amount leads into signup instead of the claim controls, which need one.
  if (link && visitor) return <PaylinkVisitorScreen link={link} />

  return (
    <OnboardingLayout>
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Payment link" onLeading={() => navigate("/")} />
        {link === undefined && (
          <div style={{ display: "flex", justifyContent: "center", padding: 48 }}>
            <Spinner size={20} />
          </div>
        )}
        {link === null && (
          <Card style={{ marginTop: 24 }}>
            <div
              style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}
            >
              This link is malformed or incomplete — check that the full URL was copied.
            </div>
          </Card>
        )}
        {link && (phase === "claiming" || phase === "reclaiming") && (
          <div style={{ marginTop: 32 }}>
            <StageProgress
              stages={
                phase === "claiming" && link.flavor === "email" ? EMAIL_CLAIM_STAGES : CLAIM_STAGES
              }
              activeKey={stage}
            />
          </div>
        )}
        {link && phase !== "claiming" && phase !== "reclaiming" && (
          <>
            <div style={{ textAlign: "center", padding: "32px 0 24px" }}>
              {(phase === "claimed" || phase === "reclaimed" || link.status === "claimed") && (
                <div style={{ marginBottom: 12 }}>
                  <DoubleCheckIcon size={40} />
                </div>
              )}
              <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
                {phase === "claimed"
                  ? "Claimed to your account"
                  : phase === "reclaimed"
                  ? "Refunded to your account"
                  : link.status === "claimed"
                  ? "This link has already been claimed"
                  : notYetClaimable && !creatorAction
                  ? "This link isn't claimable yet"
                  : link.flavor === "email"
                  ? `This link holds — locked to ${link.email ?? "an email"}`
                  : "This link holds"}
              </div>
              <div style={{ fontSize: 40, fontWeight: 700 }}>${link.amount}</div>
              {link.memo && (
                <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 6 }}>
                  “{link.memo}”
                </div>
              )}
              <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
                <StatusBadge
                  label={
                    phase === "reclaimed"
                      ? "Refunded"
                      : checking
                      ? "Checking…"
                      : link.status === "claimed"
                      ? "Claimed"
                      : "Unclaimed"
                  }
                  badgeStyle={
                    phase === "reclaimed" || link.status === "claimed" ? "pending" : "awaitingClaim"
                  }
                />
              </div>
            </div>
            {link.status === "claimed" && phase !== "claimed" && (
              <Card style={{ marginTop: 8 }}>
                <div
                  style={{
                    textAlign: "center",
                    padding: "14px 8px",
                    color: "var(--text-secondary)",
                    fontSize: 14,
                    lineHeight: 1.45,
                  }}
                >
                  Someone already claimed these funds — this link can&apos;t be claimed again.
                </div>
              </Card>
            )}
            {link.status === "unclaimed" && phase !== "reclaimed" && (
              <CopyableLinkRow url={link.url} copied={copied} onCopy={() => copy(link.url)} />
            )}
            <div
              style={{
                marginTop: "auto",
                padding: "24px 0",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              {phase === "reclaimed" || link.status !== "unclaimed" ? (
                <PrimaryGradientButton
                  title="Go to wallet"
                  buttonStyle="dark"
                  onClick={() => navigate("/")}
                />
              ) : creatorAction ? (
                <>
                  <div
                    style={{
                      textAlign: "center",
                      color: "var(--text-secondary)",
                      fontSize: 13,
                      lineHeight: 1.45,
                    }}
                  >
                    {creatorAction !== "cancel"
                      ? "This link expired unclaimed — reclaim the funds to your account."
                      : notYetClaimable
                      ? "This link is not claimable yet. Cancel it to return the funds."
                      : "Nobody has claimed this link yet. Cancel it to return the funds."}
                  </div>
                  {obsidionAccount ? (
                    <PrimaryGradientButton
                      title={creatorAction === "cancel" ? "Cancel link" : "Reclaim funds"}
                      isDisabled={checking || !canRecover}
                      onClick={() => void recover(creatorAction)}
                    />
                  ) : (
                    <PrimaryGradientButton
                      title="Sign in with passkey"
                      isLoading={signingIn}
                      onClick={signIn}
                    />
                  )}
                  <PrimaryGradientButton
                    testId="link-copy"
                    title={copied ? "Copied!" : "Copy link"}
                    buttonStyle="dark"
                    onClick={() => copy(link.url)}
                  />
                </>
              ) : notYetClaimable ? (
                <>
                  <div
                    style={{
                      textAlign: "center",
                      color: "var(--text-secondary)",
                      fontSize: 13,
                      lineHeight: 1.45,
                    }}
                  >
                    {`Claim available in ${formatClaimCountdown(
                      (claimableFrom ?? 0) - (chainNow ?? 0),
                    )}`}
                  </div>
                  <PrimaryGradientButton
                    testId="link-copy"
                    title={copied ? "Copied!" : "Copy link"}
                    buttonStyle="dark"
                    onClick={() => copy(link.url)}
                  />
                </>
              ) : link.flavor === "email" && !emailClaimAvailable() ? (
                <>
                  {/* No Google client configured: the zkJWT claim can't run here — hand off to the app. */}
                  <div
                    style={{
                      textAlign: "center",
                      color: "var(--text-secondary)",
                      fontSize: 13,
                      lineHeight: 1.45,
                    }}
                  >
                    {`Claim this link in the zk.money app on iPhone by signing in with ${
                      link.email ?? "the locked email"
                    }.`}
                  </div>
                  <PrimaryGradientButton
                    testId="link-copy"
                    title={copied ? "Copied!" : "Copy link"}
                    onClick={() => copy(link.url)}
                  />
                </>
              ) : (
                <>
                  {obsidionAccount ? (
                    <PrimaryGradientButton
                      testId="link-claim"
                      title={
                        link.flavor === "email" ? "Sign in with Google & claim" : "Claim privately"
                      }
                      isDisabled={checking || !claimDeps}
                      onClick={claim}
                    />
                  ) : (
                    <PrimaryGradientButton
                      title="Sign in with passkey"
                      isLoading={signingIn}
                      onClick={signIn}
                    />
                  )}
                  <PrimaryGradientButton
                    testId="link-copy"
                    title={copied ? "Copied!" : "Copy link"}
                    buttonStyle="dark"
                    onClick={() => copy(link.url)}
                  />
                  {obsidionAccount && link.flavor === "direct" && (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-claim-modal__alt"
                      onClick={() => setL1Open(true)}
                    >
                      Withdraw to Ethereum instead
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
      {link && l1Open && (
        <ClaimToL1Modal
          link={link}
          fragment={fragment}
          deps={claimDeps}
          onClose={() => setL1Open(false)}
          // Like a transfer: leave for Home at the passkey, where the panel's live row carries the
          // proof and the feed shows the paylink burn as a withdrawal.
          onHandOff={() => navigate("/", { replace: true })}
          onDone={() => {
            setL1Open(false)
            setPhase("claimed")
            setLink((l) => (l ? { ...l, status: "claimed" } : l))
          }}
        />
      )}
    </OnboardingLayout>
  )
}
