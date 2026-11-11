import { useState } from "react"
import { IconCircle, SettingsRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import { GradientQrCard } from "../../../ui/GradientQrCard"
import { useCopy } from "../../../ui/hooks"
import { getXmtpSender } from "../../../platform/xmtp/xmtpLifecycle"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useSession } from "../../../session/session"
import type { DeviceLinkReply, DevicePairing } from "../deviceLink"
import copy from "./DeviceLinkQr.copy"
import { openDeviceLinkQrFlow } from "./deviceLinkQrFlow"

type OnPaired = (pairing: DevicePairing, reply: DeviceLinkReply) => void

/** A row that shows the QR the keyboard's app scans to send its key over XMTP. */
export function DeviceLinkQr({ onPaired }: { onPaired: OnPaired }) {
  const [shown, setShown] = useState(false)
  return (
    <section className="ww-contacts__section" data-testid="device-link-qr">
      <span className="ww-contacts__label">{copy.section}</span>
      {shown ? (
        <Qr onPaired={onPaired} />
      ) : (
        <div className="ww-contacts__group">
          <SettingsRow
            leading={<IconCircle name="key" />}
            label={copy.title}
            description={copy.row}
            onClick={() => setShown(true)}
          />
        </div>
      )}
    </section>
  )
}

/** Mounted while the QR shows: its code lives as long as it does. */
function Qr({ onPaired }: { onPaired: OnPaired }) {
  const { page } = useSession()
  const flow = useScreenFlow(
    { sender: getXmtpSender, env: page.config.xmtpEnv, onPaired },
    openDeviceLinkQrFlow,
  )
  const state = useStore(flow.state)
  const { copied, copy: copyText } = useCopy()
  if (state.kind === "unavailable") return <p className="ww-sheet__note">{copy.unavailable}</p>
  if (state.kind === "found") return <p className="ww-sheet__note">{copy.found}</p>
  return (
    <>
      <p className="ww-sheet__note">{copy.lead}</p>
      <GradientQrCard
        payload={state.payload}
        label={copy.copyLink}
        ariaLabel={copy.qrLabel}
        copied={copied}
        onCopy={() => void copyText(state.payload)}
      />
    </>
  )
}
