import { useState } from "react"
import type { PaymentRequest } from "@obsidion/front-core"
import { RequestLinkDetailModal } from "../../features/requests/RequestLinkDetailModal"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { ActivityListSkeleton } from "../Skeletons"
import type { ActivityRowView } from "./activityView"
import { TxDetailModal } from "./TxDetailModal"
import { useActivityEntries, type ActivityEntry } from "./useActivityEntries"

const FILTERS = ["All", "Sent", "Received", "Pending"] as const
type Filter = (typeof FILTERS)[number]

function matches(entry: ActivityEntry, filter: Filter): boolean {
  if (filter === "Sent") return entry.direction === "out"
  if (filter === "Received") return entry.direction === "in"
  if (filter === "Pending") return entry.pending
  return true
}

/** Activity page: the unified feed with direction/pending filter chips. */
export function ActivityScreen() {
  const [detail, setDetail] = useState<ActivityRowView | null>(null)
  const [requestLinkDetail, setRequestLinkDetail] = useState<PaymentRequest | null>(null)
  const { entries, hydrated } = useActivityEntries(setDetail, setRequestLinkDetail)
  const [filter, setFilter] = useState<Filter>("All")
  const visible = entries.filter((e) => matches(e, filter))

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 24,
        }}
      >
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          Activity
        </span>
      </div>

      <div className="ww-chip-row">
        {FILTERS.map((f) => {
          const active = filter === f
          return (
            <button
              key={f}
              type="button"
              className="zkm-btn-reset zkm-pressable"
              style={{
                padding: "8px 16px",
                borderRadius: "var(--radius-full)",
                fontFamily: "var(--font-display)",
                fontSize: 13,
                fontWeight: 600,
                background: active ? "var(--gradient-brand)" : "var(--surface-faint)",
                color: active ? "#fff" : "var(--text-tab-inactive)",
                boxShadow: "inset 0 0 0 1px rgba(255,255,255,.08)",
              }}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          )
        })}
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-8)",
          maxWidth: 640,
        }}
      >
        {!hydrated && <ActivityListSkeleton rows={5} />}
        {hydrated && visible.map((entry) => entry.node)}
        {hydrated && visible.length === 0 && (
          <div
            style={{
              padding: "24px 16px",
              borderRadius: "var(--radius-12)",
              background: "var(--surface-card)",
              color: "var(--text-secondary)",
              textAlign: "center",
            }}
          >
            {entries.length === 0
              ? "Nothing here yet. Transactions will show up as soon as you make your first one."
              : `No ${filter.toLowerCase()} transactions yet.`}
          </div>
        )}
      </div>
      {detail && <TxDetailModal row={detail} onClose={() => setDetail(null)} />}
      {requestLinkDetail && (
        <RequestLinkDetailModal
          request={requestLinkDetail}
          requesterTag={loadWalletIdentity()?.handle ?? ""}
          onClose={() => setRequestLinkDetail(null)}
        />
      )}
    </>
  )
}
