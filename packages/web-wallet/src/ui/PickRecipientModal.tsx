import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory } from "@obsidion/front-core"
import { ContactRow, Icon, TopNavIconButton, avatarColors } from "@obsidion/web-ds"
import { filterContacts } from "../features/contacts/contactsView"

/** Recipient picker for the Send / Request quick actions; routes into the contact pay flow. */
export function PickRecipientModal({
  mode,
  onClose,
}: {
  mode: "send" | "request"
  onClose: () => void
}) {
  const navigate = useNavigate()
  const { contacts } = useContactsDirectory()
  const [query, setQuery] = useState("")
  const filtered = filterContacts(contacts, query)

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 20,
          }}
        >
          <span
            className="zkm-type-title-sm"
            style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
          >
            {mode === "send" ? "Send privately" : "Request money"}
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-16)" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "12px 16px",
              borderRadius: "var(--radius-12)",
              background: "var(--surface-faint)",
              boxShadow: "inset 0 0 0 1px rgba(255,255,255,.08)",
            }}
          >
            <Icon name="user-search" size={16} color="#BFC2D7" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search contacts"
              autoFocus
              style={{
                flex: 1,
                background: "none",
                border: "none",
                outline: "none",
                color: "var(--text-primary)",
                fontFamily: "var(--font-body)",
                fontSize: 14,
              }}
            />
          </div>

          <span
            className="zkm-type-caption"
            style={{
              color: "var(--text-secondary)",
              letterSpacing: ".1em",
              textTransform: "uppercase",
            }}
          >
            Contacts
          </span>

          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
            {filtered.map((c) => (
              <ContactRow
                key={c.id}
                tag={c.tag}
                name={c.name}
                isL1={c.addressKind === "ethereum-l1"}
                colors={avatarColors(c.tag)}
                onClick={() => {
                  onClose()
                  navigate(`/contacts/${encodeURIComponent(c.id)}/${mode}`)
                }}
              />
            ))}
            {filtered.length === 0 && (
              <span
                className="zkm-type-body-sm"
                style={{ color: "var(--text-secondary)", padding: "8px 0" }}
              >
                {contacts.length === 0
                  ? "No contacts yet — add one from the Contacts page first."
                  : "No contact matches that search."}
              </span>
            )}
          </div>

          <button
            type="button"
            className="zkm-btn-reset"
            style={{
              color: "var(--text-secondary)",
              fontSize: 13,
              textAlign: "center",
              padding: 4,
            }}
            onClick={() => {
              onClose()
              navigate("/contacts")
            }}
          >
            Manage contacts
          </button>
        </div>
      </div>
    </div>
  )
}
