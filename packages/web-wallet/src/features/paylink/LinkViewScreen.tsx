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
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  StatusBadge,
  Toast,
} from "@obsidion/web-ds"
import type { CreateStage, PaymentLink } from "./types"
import {
  claimSponsoredLink,
  decodeLink,
  viewLink,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import { getConfig } from "../../config/env"
import { accountSetupPending, ensureAccountReady } from "../onboarding/accountSetup"
import { StageProgress } from "../../ui/StageProgress"

type Stage = CreateStage | "setup"

const SETUP_STAGE = { key: "setup" as const, label: "Setting up your account (one-time)" }

const CLAIM_STAGES: { key: Stage; label: string }[] = [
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
  const { obsidionAccount } = useAccountContext()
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
  const [stage, setStage] = useState<Stage>()
  const [withSetup, setWithSetup] = useState(false)
  const [error, setError] = useState<string>()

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

  const claim = async () => {
    if (!deps) {
      setError("Enter with your passkey before claiming this link")
      return
    }
    setPhase("claiming")
    setError(undefined)
    try {
      if (accountSetupPending()) {
        setWithSetup(true)
        setStage("setup")
        await ensureAccountReady({
          wallet: deps.wallet,
          account: deps.account,
          contractService: deps.contractService,
          config: getConfig(),
        })
      }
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
          <StageProgress
            stages={withSetup ? [SETUP_STAGE, ...CLAIM_STAGES] : CLAIM_STAGES}
            activeKey={stage}
          />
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
          {error && (
            <div style={{ marginTop: 8 }}>
              <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            {link.status === "unclaimed" ? (
              <PrimaryGradientButton title="Claim privately" onClick={claim} />
            ) : (
              <PrimaryGradientButton
                title="Go to wallet"
                buttonStyle="dark"
                onClick={() => navigate("/")}
              />
            )}
          </div>
        </>
      )}
    </div>
  )
}
