import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory } from "@obsidion/front-core"
import {
  ContactRow,
  Icon,
  PrimaryGradientButton,
  SearchResultRow,
  Toast,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { filterContacts } from "../features/contacts/contactsView"
import { useInlineContactSearch } from "../features/contacts/useInlineContactSearch"

/** Recipient picker for the Send / Request quick actions; L2 rows route into the contact pay
 *  flow (adding an unsaved @tag from the registry first), L1 rows open contact detail. */
export function PickRecipientModal({
  mode,
  onClose,
}: {
  mode: "send" | "request"
  onClose: () => void
}) {
  const navigate = useNavigate()
  const { contacts, refresh } = useContactsDirectory()
  const [query, setQuery] = useState("")
  const filtered = filterContacts(contacts, query)
  const inline = useInlineContactSearch(contacts, query, refresh)
  const panel = inline.panel

  const openContact = (id: string, addressKind?: "aztec-l2" | "ethereum-l1") => {
    onClose()
    const base = `/contacts/${encodeURIComponent(id)}`
    navigate(addressKind === "ethereum-l1" ? base : `${base}/${mode}`)
  }

  const addAndOpen = async (tag: string) => {
    const added = await inline.save(tag)
    if (added) openContact(added.tag)
  }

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
          {mode === "send" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                padding: 16,
                borderRadius: "var(--radius-16)",
                background: "var(--surface-card)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Icon name="link" size={18} color="var(--accent-cyan)" />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>Send money via paylink</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                    Generate a shareable paylink. You can pay anyone, no account needed.
                  </div>
                </div>
              </div>
              <PrimaryGradientButton
                title="Create paylink"
                buttonStyle="dark"
                onClick={() => {
                  onClose()
                  navigate("/links/new")
                }}
              />
            </div>
          )}
          {mode === "request" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                padding: 16,
                borderRadius: "var(--radius-16)",
                background: "var(--surface-card)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Icon name="link" size={18} color="var(--accent-cyan)" />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>Share a request link</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                    Anyone with the link can pay you.
                  </div>
                </div>
              </div>
              <PrimaryGradientButton
                title="Create request link"
                buttonStyle="dark"
                onClick={() => {
                  onClose()
                  navigate("/requests/new")
                }}
              />
            </div>
          )}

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
              placeholder="Search or type a @tag"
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

          {inline.saveError && <Toast kind="error" message={inline.saveError} />}

          {panel.kind === "looking-up" && (
            <span
              className="zkm-type-body-sm"
              style={{ color: "var(--text-secondary)" }}
            >{`Looking up @${panel.tag}.zk.money…`}</span>
          )}
          {panel.kind === "add-offer" && (
            <SearchResultRow
              title={`@${panel.tag}`}
              subtitle={inline.isSaving ? "Adding…" : `zk.money — tap to add and ${mode}`}
              onClick={() => void addAndOpen(panel.tag)}
            />
          )}
          {panel.kind === "no-user-found" && (
            <span
              className="zkm-type-body-sm"
              style={{ color: "var(--text-secondary)" }}
            >{`No user found for @${panel.tag}.zk.money`}</span>
          )}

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
                onClick={() => openContact(c.id, c.addressKind)}
              />
            ))}
            {filtered.length === 0 && panel.kind === "none" && (
              <span
                className="zkm-type-body-sm"
                style={{ color: "var(--text-secondary)", padding: "8px 0" }}
              >
                {contacts.length === 0
                  ? "No contacts yet — type a @tag to find someone."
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
