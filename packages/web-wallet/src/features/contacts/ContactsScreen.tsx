import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  ContactStorage,
  useAddContactSheet,
  useContactsDirectory,
  useInlineAddContact,
} from "@obsidion/front-core"
import {
  Card,
  ContactRow,
  Icon,
  GlassCircleButton,
  PrimaryGradientButton,
  SearchResultRow,
  TextField,
  avatarColors,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { resolveTagForCommit, resolveTagViaRegistry } from "./registryResolution"
import {
  filterContacts,
  freshResolutionConfirms,
  inlinePanelState,
  shouldResolveInline,
} from "./contactsView"

/** Write-through for the shared add-contact hooks over ContactStorage. */
async function addContact(
  name: string,
  address: string,
  email?: string,
  verified?: boolean,
  tag?: string,
): Promise<{ success: boolean; errors?: string }> {
  try {
    await ContactStorage.get().addEntry({ name, address, email, verified, tag })
    return { success: true }
  } catch (e) {
    return { success: false, errors: e instanceof Error ? e.message : String(e) }
  }
}

const getContacts = () => ContactStorage.get().getEntries()

/** Contacts directory: search with inline registry resolution, add-by-tag, rows into detail. */
export function ContactsScreen() {
  const navigate = useNavigate()
  const ownTag = loadWalletIdentity()?.handle
  const { contacts, refresh } = useContactsDirectory()
  const [query, setQuery] = useState("")
  const [addOpen, setAddOpen] = useState(false)
  const [addTag, setAddTag] = useState("")

  const inline = useInlineAddContact({
    addContact,
    getContacts,
    refreshContacts: refresh,
    resolveTag: resolveTagViaRegistry,
    ownTag,
  })
  // The sheet resolves at commit time, so it takes the fresh-manifest resolver.
  const sheet = useAddContactSheet({
    addContact,
    getContacts,
    refreshContacts: refresh,
    resolveTag: resolveTagForCommit,
    ownTag,
  })

  // Debounced type-ahead resolution, only when the query has no local match. The ref dedups
  // re-fires caused by contacts-array refreshes so a registry lookup runs once per tag.
  const lastResolveRequested = useRef<string | null>(null)
  useEffect(() => {
    if (!shouldResolveInline(contacts, query)) {
      lastResolveRequested.current = null
      inline.resolveTag("")
      return
    }
    if (lastResolveRequested.current === query) return
    const timer = setTimeout(() => {
      lastResolveRequested.current = query
      void inline.resolveTag(query)
    }, 300)
    return () => clearTimeout(timer)
  }, [query, contacts, inline.resolveTag])

  const saveInline = async (tag: string) => {
    // Commit persists only an address the fresh-manifest resolution confirms; the cached
    // type-ahead address is display-only.
    let fresh
    try {
      fresh = await resolveTagForCommit(tag)
    } catch {
      return
    }
    if (!freshResolutionConfirms(inline.lastResolved, tag, fresh)) {
      await inline.resolveTag(tag)
      return
    }
    const added = await inline.saveResolvedTag(tag)
    if (added) navigate(`/contacts/${encodeURIComponent(added.tag)}`)
  }

  const submitSheet = async () => {
    await sheet.sheetProps.onSubmit({ tag: addTag, name: "" })
  }
  // The hook closes the sheet on success; mirror that into our open state.
  useEffect(() => {
    if (!sheet.sheetProps.visible && addOpen) {
      setAddOpen(false)
      setAddTag("")
    }
  }, [sheet.sheetProps.visible, addOpen])

  const filtered = filterContacts(contacts, query)
  const panel = inlinePanelState(contacts, query, inline.lastResolved)

  useEffect(() => {
    if (inline.saveError) {
      showReportableError(new Error(inline.saveError), "contacts:add")
    }
  }, [inline.saveError])

  return (
    <div className="ww-flow" style={{ maxWidth: 560 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 8,
        }}
      >
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          Contacts
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          <GlassCircleButton ariaLabel="My code" onClick={() => navigate("/contacts/my-code")}>
            <Icon name="qr-code" size={14} color="#fff" />
          </GlassCircleButton>
          <GlassCircleButton
            ariaLabel="Add contact"
            onClick={() => {
              sheet.open(query)
              setAddTag(query)
              setAddOpen(true)
            }}
          >
            <Icon name="plus" size={14} color="#fff" />
          </GlassCircleButton>
        </div>
      </div>

      <MessagingBanner />

      <div style={{ marginTop: 16 }}>
        <TextField
          placeholder="Search or type a @tag"
          inputMode="search"
          value={query}
          onChange={setQuery}
        />
      </div>

      {addOpen && sheet.sheetProps.visible && (
        <Card radius={16} padding={16} style={{ marginTop: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 12 }}>Add by tag</div>
          <TextField
            placeholder="@tag"
            autoFocus
            value={addTag}
            onChange={setAddTag}
            error={sheet.sheetProps.errorMessage || undefined}
            onSubmit={submitSheet}
          />
          <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
            <PrimaryGradientButton
              title={sheet.sheetProps.isResolving ? "Looking up…" : "Add contact"}
              isDisabled={sheet.sheetProps.isResolving || !addTag.trim()}
              onClick={submitSheet}
            />
            <PrimaryGradientButton
              title="Cancel"
              buttonStyle="dark"
              onClick={sheet.sheetProps.onDismiss}
            />
          </div>
        </Card>
      )}

      {panel.kind === "looking-up" && (
        <div style={{ marginTop: 16, color: "var(--text-secondary)", fontSize: 13 }}>
          Looking up @{panel.tag}.zk.money…
        </div>
      )}
      {panel.kind === "add-offer" && (
        <div style={{ marginTop: 16 }}>
          <SearchResultRow
            title={`@${panel.tag}`}
            subtitle={inline.isSaving ? "Adding…" : "zk.money — tap to add"}
            onClick={() => void saveInline(panel.tag)}
          />
        </div>
      )}
      {panel.kind === "no-user-found" && (
        <div style={{ marginTop: 16, color: "var(--text-secondary)", fontSize: 13 }}>
          No user found for @{panel.tag}.zk.money
        </div>
      )}

      <div style={{ marginTop: 20, display: "flex", flexDirection: "column" }}>
        {filtered.map((c) => (
          <ContactRow
            key={c.id}
            tag={c.tag}
            name={c.name}
            isL1={c.addressKind === "ethereum-l1"}
            colors={avatarColors(c.tag)}
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        ))}
      </div>

      {contacts.length === 0 && panel.kind === "none" && (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            No contacts yet. Contacts live on this device only — clearing site data deletes them.
          </div>
        </Card>
      )}
    </div>
  )
}
