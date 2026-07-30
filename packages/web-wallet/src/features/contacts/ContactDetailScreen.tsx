import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { ContactStorage, type Contact } from "@obsidion/front-core"
import {
  Card,
  DestructiveActionButton,
  GlassCircleButton,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  avatarColors,
} from "@obsidion/web-ds"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { addressKindLabel, findContactEntry, removeIdentityOf } from "./contactsView"

/** Minimal read-only contact detail: identity header, address kind, delete. No Send/Request until
 *  the payment-rails stage lands (AE3); the chat body arrives with U13. */
export function ContactDetailScreen() {
  const navigate = useNavigate()
  const { idOrTag } = useParams()
  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const load = useCallback(async () => {
    const entries = await ContactStorage.get().getEntries()
    setEntry(findContactEntry(entries, idOrTag ?? "") ?? null)
  }, [idOrTag])

  useEffect(() => {
    load().catch(console.warn)
  }, [load])

  const remove = async () => {
    if (!entry) return
    await ContactStorage.get().removeEntry(removeIdentityOf(entry))
    navigate("/contacts", { replace: true })
  }

  if (entry === undefined) return null
  if (entry === null) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Contact" onLeading={() => navigate("/contacts")} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Contact not found.
          </div>
        </Card>
      </div>
    )
  }

  const handle = entry.tag ?? entry.name
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
      <ScreenNavBar
        title=""
        onLeading={() => navigate("/contacts")}
        trailing={
          <GlassCircleButton ariaLabel="Delete contact" onClick={() => setConfirmingDelete(true)}>
            <Icon name="trash" size={14} color="#fff" />
          </GlassCircleButton>
        }
      />

      <MessagingBanner />

      <section style={{ textAlign: "center", padding: "24px 0 8px" }}>
        <GradientInitialAvatar
          name={handle}
          colors={avatarColors(handle)}
          size={72}
          style={{ margin: "0 auto" }}
        />
        <div style={{ fontSize: 22, fontWeight: 700, marginTop: 12 }}>@{handle}</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>zk.money</div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 10 }}>
          {addressKindLabel(entry)}
        </div>
      </section>

      <Card style={{ marginTop: 20 }}>
        <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
          No activity yet.
        </div>
      </Card>

      {confirmingDelete && (
        <Card radius={16} padding={16} style={{ marginTop: "auto" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Delete @{handle}?</div>
          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 16 }}>
            This only removes them from your device.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <DestructiveActionButton title="Delete contact" onClick={() => void remove()} />
            <PrimaryGradientButton
              title="Keep contact"
              buttonStyle="dark"
              onClick={() => setConfirmingDelete(false)}
            />
          </div>
        </Card>
      )}
    </div>
  )
}
