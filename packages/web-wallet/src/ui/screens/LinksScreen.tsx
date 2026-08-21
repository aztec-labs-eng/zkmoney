import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import {
  forgetLink,
  listLinkRecords,
  type LinkRecord,
  type LinkRecordFlavor,
} from "../../features/paylink/linkRecords"
import { loadPotDraft } from "../../features/paylink/potDraft"

const FLAVOR_LABELS: Record<LinkRecordFlavor, string> = {
  direct: "Payment link",
  email: "Email link",
  split: "Shared pot",
}

/** Links page: every link this browser created or opened, newest first, tap to reopen. */
export function LinksScreen() {
  const navigate = useNavigate()
  const [records, setRecords] = useState<LinkRecord[]>(() => listLinkRecords(localStorage))
  const draft = loadPotDraft(localStorage)

  const remove = (fragment: string) => {
    forgetLink(localStorage, fragment)
    setRecords(listLinkRecords(localStorage))
  }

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
          Links
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          <PrimaryGradientButton title="New link" onClick={() => navigate("/links/new")} />
          {getConfig().splitLinksEnabled && (
            <PrimaryGradientButton
              title="New shared pot"
              onClick={() => navigate("/links/new-split")}
            />
          )}
        </div>
      </div>

      {draft && (
        <Card radius={16} padding={16} style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable"
            style={{ width: "100%", textAlign: "left" }}
            onClick={() => navigate("/links/new-split")}
          >
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              Shared pot draft · {draft.members.length + 1} members
            </div>
            <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
              Waiting for members to join — created once everyone accepts.
            </div>
          </button>
        </Card>
      )}

      {records.length === 0 && !draft ? (
        <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 8 }}>
          Links you create or open show up here. The link itself is the only key to its funds — this
          list is stored in this browser, so keep a copy of any link you can't afford to lose.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {records.map((r) => (
            <Card key={r.fragment} radius={16} padding={16}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable"
                  style={{ flex: 1, textAlign: "left" }}
                  onClick={() => navigate(`/link#${r.fragment}`)}
                >
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {FLAVOR_LABELS[r.flavor]} · {r.detail}
                  </div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                    {r.role === "created" ? "Created" : "Opened"}{" "}
                    {new Date(r.createdAt).toLocaleDateString()}
                  </div>
                </button>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable"
                  aria-label="Remove from list"
                  style={{ color: "var(--text-secondary)", fontSize: 16, padding: 8 }}
                  onClick={() => remove(r.fragment)}
                >
                  ✕
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}
