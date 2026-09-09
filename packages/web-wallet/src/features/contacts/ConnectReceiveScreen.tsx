import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { CONNECT_BACK_VERSION } from "@obsidion/sdk"
import { ContactStorage, PendingConnectBackStorage, decodeInline } from "@obsidion/front-core"
import {
  Card,
  GradientInitialAvatar,
  PrimaryGradientButton,
  ScreenNavBar,
  avatarColors,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { addressKindLabel } from "./contactsView"
import {
  autoAddsOnOpen,
  confirmConnect,
  previewConnect,
  stashInboundConnect,
  stashToPayload,
  takeConnectStash,
  type ConnectPreview,
} from "./connectReceive"
import { verifyTag } from "./registryResolution"

type ViewState =
  | { kind: "loading" }
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  | { kind: "error"; message: string }

/** Post-unlock landing for an inbound connect link: decode + verify the stashed packet. A
 *  registry-verified sharer is added on open; an unverified or pending one needs an explicit
 *  "Add contact" before anything is written or queued. */
export function ConnectReceiveScreen() {
  const navigate = useNavigate()
  const [state, setState] = useState<ViewState>({ kind: "loading" })
  const [adding, setAdding] = useState(false)
  // The stash is consume-once; StrictMode's dev double-effect must not take it twice.
  const consumed = useRef(false)

  const add = useCallback(
    async (preview: ConnectPreview) => {
      setAdding(true)
      const result = await confirmConnect(preview, {
        addOrMergeContact: (entry) => ContactStorage.get().addOrMergeContact(entry),
        queueConnectBack: (entry) => PendingConnectBackStorage.get().enqueue(entry),
        connectBackVersion: CONNECT_BACK_VERSION,
        ownTag: loadWalletIdentity()?.handle,
      })
      setAdding(false)
      if (result.kind === "added") {
        navigate(`/contacts/${encodeURIComponent(result.navigateId)}`, { replace: true })
      } else {
        showReportableError(new Error(result.message), "contacts:connect-confirm")
        setState(result)
      }
    },
    [navigate],
  )

  useEffect(() => {
    if (consumed.current) return
    consumed.current = true
    // In-app navigations reach here without passing the App-mount capture — stash-and-strip again
    // (no-op when the fragment is already gone), then consume.
    stashInboundConnect()
    const stash = takeConnectStash()
    if (!stash) {
      navigate("/contacts", { replace: true })
      return
    }
    const identity = loadWalletIdentity()
    previewConnect(stashToPayload(stash), {
      decodeInline,
      verifyTag,
      ownTag: identity?.handle,
      ownL2Address: identity?.address,
    })
      .then((result) => {
        if (result.kind === "error") {
          showReportableError(new Error(result.message), "contacts:connect-preview")
        }
        if (result.kind === "confirm" && autoAddsOnOpen(result.preview)) return add(result.preview)
        setState(result.kind === "confirm" ? { kind: "confirm", preview: result.preview } : result)
      })
      .catch((error) => {
        showReportableError(error, "contacts:connect-preview", {
          message: "Couldn't read this code",
        })
        setState({ kind: "error", message: "Couldn't read this code" })
      })
  }, [navigate, add])

  const body = () => {
    switch (state.kind) {
      case "loading":
        return (
          <Card style={{ marginTop: 24 }}>
            <div
              style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}
            >
              Verifying code…
            </div>
          </Card>
        )
      case "self-scan":
        return (
          <Card style={{ marginTop: 24 }}>
            <div style={{ textAlign: "center", padding: "18px 8px" }}>This is your own code.</div>
          </Card>
        )
      case "error":
        return null
      case "confirm": {
        const { contact, verified, pending } = state.preview
        const handle = contact.tag ? `@${contact.tag}` : contact.name
        return (
          <>
            <section style={{ textAlign: "center", padding: "24px 0 8px" }}>
              <GradientInitialAvatar
                name={contact.tag ?? contact.name}
                colors={avatarColors(contact.tag ?? contact.name)}
                size={72}
                style={{ margin: "0 auto" }}
              />
              <div className="ww-connect__identity" style={{ fontSize: 22, fontWeight: 700, marginTop: 12 }}>{handle}</div>
              <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>
                {verified ? "Verified on zk.money" : "Unverified"}
              </div>
            </section>
            {pending && (
              <div
                style={{
                  marginTop: 16,
                  textAlign: "center",
                  color: "var(--text-secondary)",
                  fontSize: 13,
                }}
              >
                {addressKindLabel(contact)}
              </div>
            )}
            <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 12 }}>
              <PrimaryGradientButton
                title="Add contact"
                isLoading={adding}
                onClick={() => void add(state.preview)}
              />
              <PrimaryGradientButton
                title="Dismiss"
                buttonStyle="dark"
                isDisabled={adding}
                onClick={() => navigate("/contacts", { replace: true })}
              />
            </div>
          </>
        )
      }
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar title="Add contact" onLeading={() => navigate("/contacts")} />
      {body()}
      {(state.kind === "self-scan" || state.kind === "error") && (
        <div style={{ marginTop: 24 }}>
          <PrimaryGradientButton title="Back to contacts" onClick={() => navigate("/contacts")} />
        </div>
      )}
    </div>
  )
}
