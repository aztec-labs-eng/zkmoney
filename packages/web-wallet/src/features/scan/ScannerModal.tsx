import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { Icon } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { createScanHandoff } from "./scanHandoff"
import type { ScanDestination, ScanResult } from "./scanPayload"
import { useQrCamera } from "./useQrCamera"
import "./scanner.css"

export interface ScannerModalProps {
  onClose: () => void
  onShare?: () => void
  resolvePayload: (text: string) => Promise<ScanResult>
  onDestination: (destination: ScanDestination) => void
}

/** The parent owns phone/identity guards, navigation, origin and focus restoration. */
export function ScannerModal(props: ScannerModalProps) {
  const callbacks = useRef(props)
  callbacks.current = props
  const handoff = useRef<ReturnType<typeof createScanHandoff> | null>(null)
  const leaving = useRef(false)
  const mounted = useRef(false)
  const [departing, setDeparting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState("")
  const [torchBusy, setTorchBusy] = useState(false)
  const fieldId = useId()
  const messageId = useId()
  const camera = useQrCamera(!departing, (payload) => void handoff.current?.submit(payload))

  useEffect(() => {
    mounted.current = true
    const transfer = createScanHandoff({
      resolve: (payload) => callbacks.current.resolvePayload(payload),
      stopCamera: camera.stop,
      onBusy: (value) => {
        if (value) setError(null)
        setBusy(value)
      },
      onError: setError,
      onDestination: (destination) => {
        leaving.current = true
        setDeparting(true)
        callbacks.current.onDestination(destination)
      },
    })
    handoff.current = transfer
    return () => {
      mounted.current = false
      transfer.dispose()
      if (handoff.current === transfer) handoff.current = null
    }
  }, [camera.stop])

  const leave = (action: () => void) => {
    if (leaving.current) return
    leaving.current = true
    handoff.current?.dispose()
    camera.stop()
    setDeparting(true)
    action()
  }
  const close = () => leave(() => callbacks.current.onClose())
  const retry = (deviceId?: string) => {
    if (busy || leaving.current) return
    setError(null)
    camera.restart(deviceId)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!leaving.current) void handoff.current?.submit(text)
  }
  const toggleTorch = async () => {
    if (torchBusy || camera.state.kind !== "active") return
    setTorchBusy(true)
    try {
      await camera.setTorch(!camera.state.torchOn)
    } finally {
      if (mounted.current) setTorchBusy(false)
    }
  }

  const paused = camera.state.kind === "paused"
  const controls = camera.state.kind === "active" && !error && !busy && !departing ? camera.state : null
  const recovery = error ?? ("message" in camera.state ? camera.state.message : null)
  const message = recovery ?? (departing ? "Opening your code…" : busy ? "Checking your code…" : paused
    ? "Camera paused while you were away."
    : camera.state.kind === "requesting" ? "Allow camera access to scan, or paste a code below."
      : "Point your camera at a wallet QR code.")

  return (
    <Modal variant="bare" className="ww-scan" label="Scan QR code" onClose={close}>
      <div className="ww-scan__toolbar">
        <button type="button" className="ww-scan__icon-button" aria-label="Close scanner" onClick={close}>
          <Icon name="x" size={24} />
        </button>
        {controls?.torch && (
          <button type="button" className="ww-scan__icon-button" aria-label={controls.torchOn ? "Turn flashlight off" : "Turn flashlight on"}
            aria-pressed={controls.torchOn} disabled={torchBusy} onClick={() => void toggleTorch()}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="m14 2-9 12h6l-1 8 9-12h-6l1-8Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      <div className="ww-scan__preview">
        {/* Keep the video attached beneath every state panel so retry always has a capture target. */}
        <video ref={camera.videoRef} className="ww-scan__video" autoPlay muted playsInline aria-hidden="true" />
        <div className="ww-scan__frame" aria-hidden="true">
          <i /><i /><i /><i />
        </div>
        {(recovery || paused || busy || departing || camera.state.kind === "requesting") && (
          <div className="ww-scan__state">
            <p id={messageId} role={recovery ? "alert" : "status"}>{message}</p>
            {(recovery || paused) && !busy && !departing && (
              <button type="button" className="ww-scan__retry" onClick={() => retry()}>
                {paused ? "Resume camera" : "Try camera again"}
              </button>
            )}
          </div>
        )}
      </div>
      {controls && <p className="ww-scan__hint" role="status">{message}</p>}
      {!!controls?.alternatives.length && (
        <label className="ww-scan__camera">
          Camera
          <select aria-label="Camera" value={controls.deviceId ?? ""} onChange={(event) => retry(event.target.value)}>
            <option value={controls.deviceId ?? ""}>Current camera</option>
            {controls.alternatives.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
          </select>
        </label>
      )}

      <div className="ww-scan__actions">
        {props.onShare && (
          <div className="ww-scan__share">
            <span>Share @tag?</span>
            <button type="button" className="ww-scan__share-button" onClick={() => leave(() => callbacks.current.onShare?.())}>
              Show my QR code <Icon name="qr-code" size={20} />
            </button>
          </div>
        )}
        <form className="ww-scan__paste" onSubmit={submit}>
          <label htmlFor={fieldId}>Paste a link or @tag</label>
          <div className="ww-scan__paste-row">
            <input id={fieldId} type="text" value={text} onChange={(event) => setText(event.target.value)}
              autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Link or @tag"
              aria-invalid={!!error} aria-describedby={error ? messageId : undefined} disabled={busy || departing} />
            <button type="submit" className="ww-scan__continue" disabled={!text.trim() || busy || departing}>Continue</button>
          </div>
        </form>
      </div>
    </Modal>
  )
}
