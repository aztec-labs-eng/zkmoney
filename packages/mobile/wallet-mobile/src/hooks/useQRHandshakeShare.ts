import { useCallback, useEffect, useRef, useState } from "react"
import { HandshakeConnectService } from "@obsidion/sdk"
import type { Address } from "viem"
import { IssuedConnectStorage } from "@obsidion/front-core"
import { asyncStorageAdapter } from "../platform"
import { NETWORK, PAYLINK_STORAGE_URL } from "../config"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { freshUuid, mintQRHandshakeShare } from "./useQRHandshakeShare.core"

export {
  CONNECT_FORMAT_VERSION,
  freshUuid,
  mintQRHandshakeShare,
  type MintQRHandshakeShareDeps,
} from "./useQRHandshakeShare.core"

/**
 * useQRHandshakeShare — the generate-side of the QR / link contact.
 *
 * "Show my QR" mints a FRESH encrypted connect per display, uploads only the
 * ciphertext (+ a deletion-key commitment) to the extended `paylinkStorage`,
 * records the `uuid → { handle, deletionKey }` mapping locally, and renders
 * the `{name}.zk.money/connect#<handle>.<key>` link as the QR payload.
 *
 * The QR cannot render until the upload completes (the link carries the
 * server-assigned handle), so the hook exposes a small state machine the
 * screen layers over `NativeQRView`:
 *
 *   • `"minting"` — upload in flight; the screen shows a spinner in place of
 *     the QR. The sheet stays dismissable: closing mid-upload simply abandons
 *     the (still-uploading or uploaded-but-unscanned) connect to the server TTL —
 *     no explicit cleanup, and `record()` only runs on a confirmed upload so a
 *     dismissed-mid-upload sheet never leaves a dangling local record.
 *   • `"ready"` — `payload` holds the connect link; render the QR.
 *   • `"error"` — upload failed / offline; the screen shows retry copy and
 *     calls `retry()`.
 *
 * Single-use (decided): one fresh connect per display, redeemed once. We mint on
 * first show (and on explicit `retry`), not on every render.
 */

export type QRHandshakeShareStatus = "idle" | "minting" | "ready" | "error"

export interface QRHandshakeShareState {
  status: QRHandshakeShareStatus
  /** The QR payload (connect link) — set only in `"ready"`. */
  payload: string | null
  /** User-facing error copy — set only in `"error"`. */
  error: string | null
  /** Re-attempt a failed/aborted mint. */
  retry: () => void
}

export interface UseQRHandshakeShareArgs {
  /** Whether the QR sheet is presented — minting starts when this flips true. */
  visible: boolean
  /** The owner's tag (link `name`); `undefined`/empty → name-less link. */
  name: string | undefined
  /** Own L2 (Aztec) address, if readily available. */
  l2Address?: string
}

/**
 * React wrapper: mints a fresh connect the first time the sheet becomes visible
 * (and on `retry`), wiring the real `HandshakeConnectService` + `IssuedConnectStorage`
 * + own-XMTP handle. Resets to `idle` when the sheet closes so the next show
 * mints a new single-use code.
 */
export function useQRHandshakeShare({ visible, name, l2Address }: UseQRHandshakeShareArgs): QRHandshakeShareState {
  const [status, setStatus] = useState<QRHandshakeShareStatus>("idle")
  const [payload, setPayload] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Bumped to re-trigger a mint (retry). The effect keys off `visible` + this.
  const [attempt, setAttempt] = useState(0)
  // Guards against a stale async resolve writing into a re-opened sheet.
  const runIdRef = useRef(0)

  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    if (!visible) {
      // Sheet closed — abandon any in-flight/uploaded connect to the server TTL
      // and reset so the next open mints a fresh single-use code.
      runIdRef.current++
      setStatus("idle")
      setPayload(null)
      setError(null)
      return
    }

    const runId = ++runIdRef.current
    setStatus("minting")
    setPayload(null)
    setError(null)

    void (async () => {
      try {
        const ownXmtpHandle = XmtpClientManager.getInstance().getState().xmtpAddress
        if (!ownXmtpHandle) {
          throw new Error("XMTP identity not ready")
        }
        const service = new HandshakeConnectService({
          paylinkStorageUrl: PAYLINK_STORAGE_URL || undefined,
        })
        const store = IssuedConnectStorage.get(asyncStorageAdapter)
        const link = await mintQRHandshakeShare({
          name: name || undefined,
          ownXmtpHandle: ownXmtpHandle as Address,
          chain: NETWORK,
          l2Address,
          uuid: freshUuid,
          now: Date.now,
          create: (p) => service.create(p),
          record: (uuid, handle, deletionKey) => store.record(uuid, handle, deletionKey),
        })
        if (runIdRef.current !== runId) return // sheet re-opened / closed; discard
        setPayload(link)
        setStatus("ready")
      } catch (err) {
        if (runIdRef.current !== runId) return
        console.warn("[useQRHandshakeShare] mint failed", err)
        setError("Couldn't generate code — check your connection")
        setStatus("error")
      }
    })()
  }, [visible, attempt, name, l2Address])

  return { status, payload, error, retry }
}
