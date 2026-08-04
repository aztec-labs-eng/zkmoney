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
  Toast,
} from "@obsidion/web-ds"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { useCopy } from "../../ui/hooks"
import { StageProgress } from "../../ui/StageProgress"
import type { CreateStage, PaymentLink } from "./types"
import {
  claimSponsoredLink,
  decodeLink,
  viewLink,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"

const CLAIM_STAGES: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Reconstructing the link's escrow" },
  { key: "signing", label: "Authorizing with your passkey" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

/** Payment link detail (/link#fragment): amount, status, sponsored claim. */
export function LinkViewScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount, accountExists, retryUnlock } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()

  const deps: SponsoredPaylinkDeps | undefined = useMemo(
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
  const [phase, setPhase] = useState<"view" | "claiming" | "claimed">("view")
  const [stage, setStage] = useState<CreateStage>()
  const [error, setError] = useState<string>()
  const [signingIn, setSigningIn] = useState(false)
  const { copied, copy } = useCopy()

  useEffect(() => {
    if (!fragment) {
      setLink(null)
      return
    }
    let cancelled = false
    // Show the amount immediately from the fragment; refine the on-chain status
    // once the wallet is ready (a not-yet-onboarded visitor still sees the link).
    try {
      setLink(decodeLink(fragment))
    } catch {
      setLink(null)
      return
    }
    if (deps) {
      viewLink(deps, fragment)
        .then((l) => !cancelled && setLink(l))
        // Transport failures keep the decoded view but tell the user the
        // status is unverified (viewLink only maps note-gone to "claimed").
        .catch(
          (e: unknown) =>
            !cancelled &&
            setError(
              `Could not check the link's status: ${e instanceof Error ? e.message : String(e)}`,
            ),
        )
    }
    return () => {
      cancelled = true
    }
  }, [deps, fragment])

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
    setError(undefined)
    try {
      await getAuthService().unlock()
      await retryUnlock()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSigningIn(false)
    }
  }

  const claim = async () => {
    if (!deps) {
      setError("The wallet is still loading — try again in a moment")
      return
    }
    setPhase("claiming")
    setError(undefined)
    try {
      await claimSponsoredLink(deps, fragment, setStage)
      setPhase("claimed")
      setLink((l) => (l ? { ...l, status: "claimed" } : l))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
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
      {link && phase === "claiming" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress stages={CLAIM_STAGES} activeKey={stage} />
        </div>
      )}
      {link && phase !== "claiming" && (
        <>
          <div style={{ textAlign: "center", padding: "32px 0 24px" }}>
            {phase === "claimed" && (
              <div style={{ marginBottom: 12 }}>
                <DoubleCheckIcon size={40} />
              </div>
            )}
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              {phase === "claimed" ? "Claimed to your account" : "This link holds"}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${link.amount}</div>
            <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
              <StatusBadge
                label={link.status === "claimed" ? "Claimed" : "Unclaimed"}
                badgeStyle={link.status === "claimed" ? "pending" : "awaitingClaim"}
              />
            </div>
          </div>
          {link.status === "unclaimed" && (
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
          {error && (
            <div style={{ marginTop: 8 }}>
              <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
            </div>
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
            {link.status !== "unclaimed" ? (
              <PrimaryGradientButton
                title="Go to wallet"
                buttonStyle="dark"
                onClick={() => navigate("/")}
              />
            ) : (
              <>
                {obsidionAccount ? (
                  <PrimaryGradientButton title="Claim privately" onClick={claim} />
                ) : (
                  <PrimaryGradientButton
                    title="Sign in with passkey"
                    isLoading={signingIn}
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
