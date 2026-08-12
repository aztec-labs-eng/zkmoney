import { useState } from "react"
import {
  GlassCircleButton,
  HomeQuickActionsRow,
  Icon,
  IconCircle,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { useBalance, type PaymentRequest } from "@obsidion/front-core"
import { useNavigate } from "react-router-dom"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { pastedLinkRoute } from "../../features/paylink/pastedLink"
import { LostRegistrationNoticeCard } from "../../features/onboarding/LostRegistrationNoticeCard"
import {
  useRegistrationEscalated,
  useTagPresentationPending,
} from "../../features/onboarding/webRegistration"
import { useSipaDeposits } from "../../features/deposit/useSipaDeposits"
import { RequestLinkDetailModal } from "../../features/requests/RequestLinkDetailModal"
import { PickRecipientModal } from "../PickRecipientModal"
import { useHideBalances } from "../prefs"
import { ActivityListSkeleton, BalanceSkeleton } from "../Skeletons"
import type { ActivityRowView } from "./activityView"
import { TxDetailModal } from "./TxDetailModal"
import { useActivityEntries } from "./useActivityEntries"

function formatUsd(balance: string): string {
  const n = Number(balance)
  if (!Number.isFinite(n)) return `$${balance}`
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Home. Reached only with a claimed identity (App.tsx gate). Balance comes from
 * the shared front-core asset layer (same as mobile); the SIPA sync loop runs
 * here while the page is open and refreshes that layer when a deposit is
 * claimed.
 */
export function HomeScreen() {
  const navigate = useNavigate()
  const identity = loadWalletIdentity()
  // Until the boot detection settles a pending registration, the tag renders as
  // claiming-in-progress — never as settled ownership of a name that may be lost.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const { boldBalance, boldAsset, balanceKnown } = useBalance()
  const [hideBal, setHideBal] = useHideBalances()
  const [picker, setPicker] = useState<"send" | "request" | null>(null)
  const [pastedLink, setPastedLink] = useState("")
  const [detail, setDetail] = useState<ActivityRowView | null>(null)
  const [requestLinkDetail, setRequestLinkDetail] = useState<PaymentRequest | null>(null)
  const { entries, hydrated } = useActivityEntries(setDetail, setRequestLinkDetail)
  useSipaDeposits()

  return (
    <>
      <LostRegistrationNoticeCard />

      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 36 }}>
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          gm{identity ? `, @${identity.handle}` : ""}
          {claiming && identity && (
            // The only place web offers the manual completion path — unreachable from here
            // otherwise, and an escalated claim has no background driver left behind it.
            <button
              type="button"
              className="zkm-btn-reset zkm-type-body-sm"
              style={{ color: "var(--text-secondary)", textDecoration: "underline" }}
              onClick={() => navigate(`/claim/${identity.handle}`)}
            >
              {escalated ? " · still claiming — check" : " · claiming…"}
            </button>
          )}
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          Your money is private by default.
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 32 }}>
        <span
          className="zkm-type-caption"
          style={{
            color: "var(--text-secondary)",
            letterSpacing: ".12em",
            textTransform: "uppercase",
          }}
        >
          Total private balance
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          {!hideBal && !balanceKnown ? (
            <BalanceSkeleton />
          ) : (
            <span
              className="zkm-type-hero"
              style={{
                background: "var(--gradient-title)",
                WebkitBackgroundClip: "text",
                backgroundClip: "text",
                color: "transparent",
              }}
            >
              {hideBal ? "$••••••" : formatUsd(boldBalance)}
            </span>
          )}
          <GlassCircleButton
            ariaLabel="Toggle balance visibility"
            onClick={() => setHideBal(!hideBal)}
          >
            <Icon name={hideBal ? "eye-off" : "eye"} size={16} color="#fff" />
          </GlassCircleButton>
        </div>
        {boldAsset && (
          <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
            {boldAsset.symbol}
          </span>
        )}
      </div>

      <div style={{ maxWidth: 480, marginBottom: 40 }}>
        <HomeQuickActionsRow
          actions={[
            { title: "Send", icon: "arrowshape-right", onClick: () => setPicker("send") },
            { title: "Request", icon: "receive", onClick: () => setPicker("request") },
            { title: "Add funds", icon: "tray-deposit", onClick: () => navigate("/receive") },
            { title: "Withdraw", icon: "tray-withdraw", onClick: () => navigate("/withdraw") },
          ]}
        />
      </div>

      <div className="ww-home-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-12)" }}>
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span
              className="zkm-type-section"
              style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
            >
              Recent activity
            </span>
            <button
              type="button"
              className="zkm-btn-reset zkm-type-body-sm"
              style={{ color: "var(--text-secondary)" }}
              onClick={() => navigate("/activity")}
            >
              View all
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
            {!hydrated && <ActivityListSkeleton rows={3} />}
            {hydrated && entries.slice(0, 4).map((entry) => entry.node)}
            {hydrated && entries.length === 0 && (
              <div
                style={{
                  padding: "24px 16px",
                  borderRadius: "var(--radius-12)",
                  background: "var(--surface-card)",
                  color: "var(--text-secondary)",
                  textAlign: "center",
                }}
              >
                No activity yet — add funds or send your first payment to get started.
              </div>
            )}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-16)" }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              padding: 20,
              borderRadius: "var(--radius-16)",
              background: "var(--surface-card)",
              boxShadow: "inset 0 0 0 1px rgba(255,255,255,.06)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <IconCircle name="qr-code" />
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span
                  className="zkm-type-card-title"
                  style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
                >
                  Get paid
                </span>
                <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                  Share your handle — no addresses.
                </span>
              </div>
            </div>
            <PrimaryGradientButton
              title="Show my code"
              buttonStyle="dark"
              onClick={() => navigate("/contacts/my-code")}
            />
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              padding: 20,
              borderRadius: "var(--radius-16)",
              background: "var(--surface-card)",
              boxShadow: "inset 0 0 0 1px rgba(255,255,255,.06)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <IconCircle name="link" />
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span
                  className="zkm-type-card-title"
                  style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
                >
                  Payment link
                </span>
                <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                  Send money to anyone with a link.
                </span>
              </div>
            </div>
            <PrimaryGradientButton
              title="Create payment link"
              buttonStyle="dark"
              onClick={() => navigate("/links/new")}
            />
            {/* SPA-routes a pasted link straight to /link# — no reload, PXE stays warm, MSK stays
                unlocked. Navigates the moment the pasted text decodes as a paylink. */}
            <TextField
              placeholder="Paste a link to claim"
              inputMode="url"
              value={pastedLink}
              onChange={(v) => {
                setPastedLink(v)
                const route = pastedLinkRoute(v)
                if (route) navigate(route)
              }}
              error={
                pastedLink.trim() && !pastedLinkRoute(pastedLink)
                  ? "Not a payment link — check the full URL was copied."
                  : undefined
              }
            />
          </div>
        </div>
      </div>

      {picker && <PickRecipientModal mode={picker} onClose={() => setPicker(null)} />}
      {detail && <TxDetailModal row={detail} onClose={() => setDetail(null)} />}
      {requestLinkDetail && (
        <RequestLinkDetailModal
          request={requestLinkDetail}
          requesterTag={identity?.handle ?? ""}
          onClose={() => setRequestLinkDetail(null)}
        />
      )}
    </>
  )
}
