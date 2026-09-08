import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { baseMetricsId } from "../lib/analytics"
import { Modal } from "./Modal"
import { useCopy } from "./hooks"

/**
 * Reveal-and-copy sheet for the base metrics identifier (ULT-741). Only the user sees the id here;
 * handing it to support is their deliberate act of joining the device's anonymous event and
 * error-report histories, which the server alone can never link. Display and clipboard only —
 * nothing on this path sends the id anywhere.
 */
export function SupportIdModal({ onClose }: { onClose: () => void }) {
  const { copied, copy } = useCopy()
  const id = baseMetricsId()
  return (
    <Modal variant="create" label="Support ID" onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Support ID
      </GradientText>
      <div className="ww-supportid">
        <p className="ww-supportid__note">
          Sharing this ID with customer support links your anonymous usage events and error reports
          together, so support can see more of what led up to a problem. It stays on this device
          unless you share it yourself.
        </p>
        <code className="ww-supportid__id">{id}</code>
      </div>
      <PrimaryGradientButton title={copied ? "Copied" : "Copy ID"} onClick={() => void copy(id)} />
    </Modal>
  )
}
