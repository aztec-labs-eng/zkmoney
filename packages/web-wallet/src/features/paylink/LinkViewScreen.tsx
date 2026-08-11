import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import {
  Card,
  DoubleCheckIcon,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  StatusBadge,
} from "@obsidion/web-ds"
import { decodePaylinkInline, EmailMismatchError } from "@obsidion/sdk"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { useCopy } from "../../ui/hooks"
import { StageProgress } from "../../ui/StageProgress"
import type { CreateStage, PaymentLink } from "./types"
import { emailClaimAvailable, obtainEmailClaimProof, type EmailClaimStage } from "./emailClaim"
import {
  claimSponsoredLink,
  creatorRowFor,
  decodeLink,
  refundSponsoredLink,
  viewLink,
  type SponsoredPaylinkDeps,
  type ViewLinkDeps,
} from "./sponsoredPaylink"

type ClaimStage = CreateStage | EmailClaimStage

const CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "building", label: "Reconstructing the link's escrow" },
  { key: "signing", label: "Authorizing with your passkey" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

/** Email flavor: Google sign-in + the zkJWT prove come before the claim itself. */
const EMAIL_CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "signing-in", label: "Signing in with Google" },
  { key: "proving-jwt", label: "Proving your email — this can take a minute" },
  ...CLAIM_STAGES,
]

/** Payment link detail (/link#fragment): amount, status, sponsored claim. */
export function LinkViewScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount, accountExists, retryUnlock } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()

  /** Nullifier status needs only wallet + contracts — runs before passkey unlock. */
  const viewDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService
        ? {
            wallet: obsidionWallet,
            contractService,
            account: obsidionAccount,
            tokenService: tokenService ?? undefined,
          }
        : undefined,
    [obsidionWallet, contractService, obsidionAccount, tokenService],
  )

  const claimDeps: SponsoredPaylinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && obsidionAccount && tokenService && teeSigner && contractService
        ? {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
            teeSigner,
          }
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, teeSigner, contractService],
  )

  const fragment = location.hash.replace(/^#/, "")
  const [link, setLink] = useState<PaymentLink | null>()
  const [phase, setPhase] = useState<"view" | "claiming" | "claimed" | "reclaiming" | "reclaimed">(
    "view",
  )
  const [stage, setStage] = useState<ClaimStage>()
  const [checking, setChecking] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [creatorRow, setCreatorRow] = useState<Awaited<ReturnType<typeof creatorRowFor>>>(null)
  const [chainNow, setChainNow] = useState<number>()
  const { copied, copy } = useCopy()

  // Creator-side reclaim: only for an email link this device created, still unclaimed,
  // and past its claim window (web deposits open immediately, so post-expiry is the
  // only refund window). The window is defined in CHAIN time — the contract's check
  // runs against block timestamps — so gate on the chain tip when it's readable and
  // only fall back to wall clock while it isn't. Reclaiming additionally needs the
  // creator's account unlocked.
  const expiredCreatorLink =
    link?.flavor === "email" &&
    link.status === "unclaimed" &&
    !!creatorRow &&
    !creatorRow.isRefunded &&
    !creatorRow.isClaimed &&
    typeof creatorRow.untilClaimable === "number" &&
    (chainNow ?? Date.now() / 1000) > creatorRow.untilClaimable
  const reclaimable =
    expiredCreatorLink &&
    !!obsidionAccount &&
    creatorRow?.obsidionAccountAddress === obsidionAccount.getAddress().toString()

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
    if (viewDeps) {
      void Promise.resolve(viewDeps.wallet.node?.getBlock("latest" as never))
        .then(
          (b) =>
            !cancelled && b && setChainNow(Number(b.header.globalVariables.timestamp)),
        )
        .catch(() => {})
      setChecking(true)
      viewLink(viewDeps, fragment)
        .then((l) => !cancelled && setLink(l))
        // Transport failures keep the decoded view but tell the user the
        // status is unverified (viewLink only maps note-gone to "claimed").
        .catch((e: unknown) => {
          if (cancelled) return
          showReportableError(e, "paylink:status", {
            message: `Could not check the link's status: ${
              e instanceof Error ? e.message : String(e)
            }`,
          })
        })
        .finally(() => !cancelled && setChecking(false))
    }
    return () => {
      cancelled = true
    }
  }, [viewDeps, fragment])

  /**
   * Claiming needs the account key, and /link sits outside the wallet's unlock gate on purpose so a
   * visitor sees the amount first. A memory-lost MSK re-derives here from one passkey assertion; a
   * browser holding no account record at all goes through /enter, which returns to this link.
   */
  const signIn = async () => {
    if (accountExists === false) {
      navigate("/enter", { state: { next: `/link#${fragment}` } })
      return
    }
    setSigningIn(true)
    try {
      await getAuthService().unlock()
      await retryUnlock()
    } catch (e) {
      showReportableError(e, "paylink:signin")
      fireEvent("action_failed", { action: "paylink:signin", code: failureCode(e) })
    } finally {
      setSigningIn(false)
    }
  }

  const claim = async () => {
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:claim",
      )
      return
    }
    const isEmail = link?.flavor === "email"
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
      } else {
        showReportableError(e, "paylink:claim")
        fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
      }
      setPhase("view")
    }
  }

  const reclaim = async () => {
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:reclaim",
      )
      return
    }
    setPhase("reclaiming")
    try {
      await refundSponsoredLink(claimDeps, fragment, setStage)
      setPhase("reclaimed")
    } catch (e) {
      showReportableError(e, "paylink:reclaim")
      fireEvent("action_failed", { action: "paylink:reclaim", code: failureCode(e) })
      setPhase("view")
    }
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
      <ScreenNavBar title="Payment link" onLeading={() => navigate("/")} />
      {link === undefined && (
        <div style={{ display: "flex", justifyContent: "center", padding: 48 }}>
          <Spinner size={20} />
        </div>
      )}
      {link === null && (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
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
                    : link.flavor === "email"
                      ? `This link holds — locked to ${link.email ?? "an email"}`
                      : "This link holds"}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${link.amount}</div>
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
            <GlassRowCard>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <Icon name="link" size={18} color="var(--text-secondary)" />
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    fontSize: 13,
                  }}
                >
                  {link.url}
                </span>
                <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
              </div>
            </GlassRowCard>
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
            ) : link.flavor === "email" && (expiredCreatorLink || !emailClaimAvailable()) ? (
              <>
                {/* Expired: the claim window is over, only the creator's reclaim can spend the
                    escrow. Unexpired but no Google client configured: the zkJWT claim can't run
                    here — hand off to the app. */}
                <div
                  style={{
                    textAlign: "center",
                    color: "var(--text-secondary)",
                    fontSize: 13,
                    lineHeight: 1.45,
                  }}
                >
                  {expiredCreatorLink
                    ? "This link expired unclaimed — reclaim the funds to your account."
                    : `Claim this link in the zk.money app on iPhone by signing in with ${
                        link.email ?? "the locked email"
                      }.`}
                </div>
                {reclaimable ? (
                  <PrimaryGradientButton
                    title="Reclaim funds"
                    // claimDeps materializes after unlock (tokenService/teeSigner); an early
                    // click would only hit the wallet-still-loading guard.
                    isDisabled={checking || !claimDeps}
                    onClick={reclaim}
                  />
                ) : expiredCreatorLink && !obsidionAccount ? (
                  <PrimaryGradientButton
                    title="Sign in with passkey"
                    isLoading={signingIn}
                    isDisabled={checking}
                    onClick={signIn}
                  />
                ) : null}
                <PrimaryGradientButton
                  title={copied ? "Copied!" : "Copy link"}
                  buttonStyle={expiredCreatorLink ? "dark" : undefined}
                  onClick={() => copy(link.url)}
                />
              </>
            ) : (
              <>
                {obsidionAccount ? (
                  <PrimaryGradientButton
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
                    isDisabled={checking}
                    onClick={signIn}
                  />
                )}
                <PrimaryGradientButton
                  title={copied ? "Copied!" : "Copy link"}
                  buttonStyle="dark"
                  onClick={() => copy(link.url)}
                />
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
