import { Navigate, useNavigate } from "react-router-dom"
import type { Contact } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  GradientInitialAvatar,
  GradientText,
  PrimaryGradientButton,
  Spinner,
  avatarColors,
} from "@obsidion/web-ds"
import { Modal } from "../../parts/Modal"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { getXmtpSender } from "../../../platform/xmtp/xmtpLifecycle"
import { useSession } from "../../../session/session"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import {
  connectReceiveFlowDeps,
  openConnectReceiveFlow,
} from "@obsidion/wallet-features/flows/contacts/connectReceiveFlow"
import { stashInboundConnect, takeConnectStash } from "@obsidion/wallet-features/connectStash"
import copy from "@obsidion/wallet-features/contacts/ConnectReceiveScreen/ConnectReceiveScreen.copy"
import { tabStash } from "../../../platform/storage/tabStash"
import { fmt } from "../../../lib/fmt"

const handleOf = (contact: Contact) => (contact.tag ? `@${contact.tag}` : contact.name)

/** Post-unlock landing for an inbound connect link: decode + verify the stashed packet, then
 *  require an explicit "Add contact" before anything is written or queued (AE10). Rendered as a
 *  sheet over the contacts directory, which is where a dismiss lands. */
export function ConnectReceiveScreen() {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({ navigate }, (latest) =>
    openConnectReceiveFlow(
      connectReceiveFlowDeps(session, {
        takeStash: () => {
          // In-app navigations reach here without passing the App-mount capture — stash-and-strip
          // again (no-op when the fragment is already gone), then consume.
          stashInboundConnect(window.location, window.history, tabStash)
          return takeConnectStash(tabStash)
        },
        sendConnectBack: () => {
          const sender = getXmtpSender()
          return sender ? (peer, content) => sender.sendConnectBack(peer, content) : undefined
        },
      }),
      latest,
    ),
  )
  const { sheet: state, adding } = useStore(flow.state)

  const dismiss = () => navigate("/contacts", { replace: true })

  const sheet = () => {
    switch (state.kind) {
      case "loading":
        return (
          <Modal variant="create" label={copy.title} onClose={dismiss}>
            <div className="ww-connect__status">
              <Spinner size={20} />
              {copy.verifying}
            </div>
          </Modal>
        )
      case "self-scan":
        return (
          <Modal variant="create" label={copy.title} onClose={dismiss}>
            <div className="ww-connect__status">{copy.ownCode}</div>
          </Modal>
        )
      case "conflict":
        return (
          <Modal variant="create" label={copy.title} onClose={dismiss}>
            <div className="ww-connect__status">
              {fmt(copy.conflict, {
                scanned: handleOf(state.scanned),
                existing: handleOf(state.existing),
              })}
            </div>
          </Modal>
        )
      case "error":
        // The reportable-error sheet already carries the message.
        return <Navigate to="/contacts" replace />
      case "confirm": {
        const { contact } = state.preview
        const handle = handleOf(contact)
        const avatarKey = contact.tag ?? contact.name
        return (
          <Modal variant="create" label={copy.title} onClose={adding ? undefined : dismiss}>
            <div className="ww-create-modal__body">
              <div className="ww-create-modal__head">
                <GradientInitialAvatar
                  name={avatarKey}
                  colors={avatarColors(avatarKey)}
                  size={64}
                />
                <div className="ww-share-modal__title">
                  <GradientText size={24} weight={700} className="ww-connect__identity">
                    {handle}
                  </GradientText>
                  <span className="ww-connect__sub">{copy.wantsToConnect}</span>
                </div>
              </div>
              <div className="ww-connect__actions">
                <PrimaryGradientButton
                  title={copy.add}
                  isLoading={adding}
                  onClick={() => void flow.add()}
                />
                <PrimaryGradientButton
                  title={copy.decline}
                  buttonStyle="secondary"
                  isDisabled={adding}
                  onClick={dismiss}
                />
              </div>
            </div>
          </Modal>
        )
      }
    }
  }

  return (
    <>
      <ContactsScreen />
      {sheet()}
    </>
  )
}
