import { bytesToHex } from "viem"
import { memoryStore } from "@obsidion/front-core"
import type { LiveXmtpSender } from "../../../platform/xmtp/xmtpLifecycle"
import { warnFailure } from "../backupFailure"
import { pairUrl, type DeviceLinkReply, type DevicePairing } from "../deviceLink"

/** How often the wallet looks for the keyboard's offer while the QR shows. */
const POLL_MS = 3_000
/** Phone and computer clocks disagree; an offer sent this long before the QR still counts. */
const CLOCK_SLACK_NS = 10n * 60n * 1_000_000_000n

export type DeviceLinkQrState =
  | { kind: "unavailable" }
  | { kind: "waiting"; payload: string }
  | { kind: "found" }

export interface DeviceLinkQrInputs {
  sender: () => LiveXmtpSender | null
  env: string
  onPaired: (pairing: DevicePairing, reply: DeviceLinkReply) => void
}

/**
 * Shows a one-time code for the keyboard's app to scan and answers the first offer that carries
 * it. The code lives only as long as the screen, so a closed QR answers nothing.
 */
export function openDeviceLinkQrFlow(latest: () => DeviceLinkQrInputs) {
  const sender = latest().sender()
  const code = bytesToHex(crypto.getRandomValues(new Uint8Array(16))).slice(2)
  const state = memoryStore<DeviceLinkQrState>(
    sender ? { kind: "waiting", payload: pairUrl(sender.xmtpAddress, code, latest().env) } : { kind: "unavailable" },
  )
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      if (!sender || state.get().kind !== "waiting") return
      const since = BigInt(Date.now()) * 1_000_000n - CLOCK_SLACK_NS
      const look = async () => {
        if (signal.aborted) return
        const found = await sender.findDeviceLinkOffer(code, since).catch((err: unknown) => {
          warnFailure("device link read failed", err)
          return undefined
        })
        if (signal.aborted) return
        if (!found) return void setTimeout(() => void look(), POLL_MS)
        const { pubkey, prf, credentialId } = found.offer
        state.set({ kind: "found" })
        latest().onPaired({ pubkey, prf, credentialId }, { conversationId: found.conversationId, code })
      }
      void look()
    },
  }
}
