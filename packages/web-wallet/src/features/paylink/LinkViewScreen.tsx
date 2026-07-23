import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useAztecContext } from "@obsidion/front-core"
import {
  Card,
  DoubleCheckIcon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  StatusBadge,
  Toast,
} from "@obsidion/web-ds"
import type { CreateStage, PaymentLink, PaylinkGateway } from "./gateway"
import { createPaylinkGateway } from "./realGateway"
import { StageProgress } from "../../ui/StageProgress"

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
  const walletRef = useRef(obsidionWallet)
  walletRef.current = obsidionWallet
  const gateway: PaylinkGateway = useMemo(() => createPaylinkGateway(() => walletRef.current), [])

  const fragment = location.hash.replace(/^#/, "")
  const [link, setLink] = useState<PaymentLink | null>()
  const [phase, setPhase] = useState<"view" | "claiming" | "claimed">("view")
  const [stage, setStage] = useState<CreateStage>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!fragment) {
      setLink(null)
      return
    }
    let cancelled = false
    gateway
      .view(fragment)
      .then((l) => !cancelled && setLink(l))
      .catch(() => !cancelled && setLink(null))
    return () => {
      cancelled = true
    }
  }, [gateway, fragment])

  const claim = async () => {
    setPhase("claiming")
    setError(undefined)
    try {
      await gateway.claim(fragment, setStage)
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
