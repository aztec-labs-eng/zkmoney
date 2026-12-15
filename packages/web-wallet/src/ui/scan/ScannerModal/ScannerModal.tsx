import { Icon } from "@obsidion/web-ds"
import { useId, useRef, useState, type FormEvent } from "react"
import { PhoneIcon } from "../../parts/PhoneIcon"
import { Modal } from "../../parts/Modal"
import scanCopy from "@obsidion/wallet-features/scan/scan.copy"
import {
  createScanHandoff,
  type ScanDestination,
  type ScanErrorCode,
  type ScanResult,
} from "@obsidion/wallet-features/scan/scanHandoff"
import { useQrCamera } from "../useQrCamera"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import { useScreenFlow } from "../../parts/useScreenFlow"
import styles from "./ScannerModal.module.css"

const copy = scanCopy.scanner

export interface ScannerModalProps {
  onClose: () => void
  onShare?: () => void
  resolvePayload: (text: string) => Promise<ScanResult>
  onDestination: (destination: ScanDestination) => void
}

/** The parent owns phone/identity guards, navigation, the opener and focus restoration. */
export function ScannerModal(props: ScannerModalProps) {
  const leaving = useRef(false)
  const exitRequested = useRef(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const submittedSource = useRef<"camera" | "manual">("camera")
  const acceptedSource = useRef<"camera" | "manual">("camera")
  const [departing, setDeparting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ code: ScanErrorCode; source: "camera" | "manual" } | null>(
    null,
  )
  const [text, setText] = useState("")
  const [torchBusy, setTorchBusy] = useState(false)
  const fieldId = useId()
  const messageId = useId()
  const camera = useQrCamera(!departing, (payload) => {
    submittedSource.current = "camera"
    void handoff.submit(payload)
  })
  const handoff = useScreenFlow(
    {
      resolve: (payload: string) => {
        acceptedSource.current = submittedSource.current
        return props.resolvePayload(payload)
      },
      stopCamera: camera.stop,
      onBusy: (value: boolean) => {
        if (value) setError(null)
        setBusy(value)
      },
      onError: (code: ScanErrorCode) => setError({ code, source: acceptedSource.current }),
      onDestination: (destination: ScanDestination) => {
        leaving.current = true
        setDeparting(true)
        props.onDestination(destination)
      },
    },
    createScanHandoff,
  )

  useDomLayoutEffect(() => {
    // A removed retry, torch or camera selector must not leave keyboard focus behind the dialog.
    if (!leaving.current && document.activeElement === document.body)
      closeButton.current?.focus({ preventScroll: true })
  }, [camera.state, error, busy, departing])

  const leave = (action: () => void, allowAfterDestination = false) => {
    if (exitRequested.current || (leaving.current && !allowAfterDestination)) return
    exitRequested.current = true
    leaving.current = true
    handoff.dispose()
    camera.stop()
    setDeparting(true)
    action()
  }
  const close = () => leave(props.onClose, true)
  const retry = (deviceId?: string) => {
    if (busy || leaving.current) return
    setError(null)
    camera.restart(deviceId)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!leaving.current) {
      submittedSource.current = "manual"
      void handoff.submit(text)
    }
  }
  const toggleTorch = async () => {
    if (torchBusy || camera.state.kind !== "active") return
    setTorchBusy(true)
    try {
      await camera.setTorch(!camera.state.torchOn)
    } finally {
      setTorchBusy(false)
    }
  }

  const paused = camera.state.kind === "paused"
  const controls =
    camera.state.kind === "active" && !error && !busy && !departing ? camera.state : null
  const recovery = error
    ? scanCopy[error.code]
    : "message" in camera.state
    ? camera.state.message
    : null
  const message =
    recovery ??
    (departing
      ? copy.opening
      : busy
      ? copy.checking
      : paused
      ? copy.paused
      : camera.state.kind === "requesting"
      ? copy.requesting
      : copy.pointing)

  return (
    <Modal variant="bare" className={styles.scan} label={copy.label} onClose={close}>
      <div className={styles.toolbar}>
        <button
          ref={closeButton}
          type="button"
          className={styles.iconButton}
          aria-label={copy.close}
          onClick={close}
        >
          <Icon name="x" size={24} color="rgba(var(--ink-rgb), 0.6)" />
        </button>
        {controls?.torch && (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={controls.torchOn ? copy.torchOff : copy.torchOn}
            aria-pressed={controls.torchOn}
            disabled={torchBusy}
            onClick={() => void toggleTorch()}
          >
            <PhoneIcon name="flashlight" size={24} />
          </button>
        )}
      </div>

      <div className={styles.preview}>
        {/* Keep the video attached beneath every state panel so retry always has a capture target. */}
        <video
          ref={camera.videoRef}
          className={styles.video}
          autoPlay
          muted
          playsInline
          aria-hidden="true"
        />
        <div className={styles.frame} aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        {(recovery || paused || busy || departing || camera.state.kind === "requesting") && (
          <div className={styles.state}>
            <p id={messageId} role={recovery ? "alert" : "status"}>
              {message}
            </p>
            {(recovery || paused) && !busy && !departing && (
              <button type="button" className={styles.retry} onClick={() => retry()}>
                {paused ? copy.resume : copy.retry}
              </button>
            )}
          </div>
        )}
        {/* Over the preview, so the camera list showing up never resizes it. */}
        {!!controls?.alternatives.length && (
          <label className={styles.camera}>
            {copy.camera}
            <select
              aria-label={copy.camera}
              value={controls.deviceId ?? ""}
              onChange={(event) => retry(event.target.value)}
            >
              <option value={controls.deviceId ?? ""}>{copy.currentCamera}</option>
              {controls.alternatives.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {/* The hint's line is held from the start, so the preview keeps its size as the camera starts. */}
      <p className={styles.hint} role="status">
        {controls && message}
      </p>

      <div className={styles.actions}>
        {props.onShare && (
          <div className={styles.share}>
            <span>{copy.shareAsk}</span>
            <button
              type="button"
              className={styles.shareButton}
              disabled={departing}
              onClick={() => leave(() => props.onShare?.())}
            >
              {copy.share} <PhoneIcon name="qr-code" size={24} />
            </button>
          </div>
        )}
        <form className={styles.paste} onSubmit={submit}>
          <label htmlFor={fieldId}>{copy.pasteLabel}</label>
          <div className={styles.pasteRow}>
            <input
              autoCorrect="off"
              id={fieldId}
              className="zkm-field-focus"
              type="text"
              value={text}
              onChange={(event) => setText(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={copy.pastePlaceholder}
              aria-invalid={error?.source === "manual"}
              aria-describedby={error?.source === "manual" ? messageId : undefined}
              disabled={busy || departing}
            />
            <button
              type="submit"
              className={`zkm-gradient-button zkm-on-brand ${styles.continue}`}
              disabled={!text.trim() || busy || departing}
            >
              {copy.continue}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  )
}
