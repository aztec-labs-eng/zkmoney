import { useState } from "react"
import { Callout, Modal, PrimaryGradientButton, TextField } from "@obsidion/web-ds"

/**
 * Master-secret import. The real ceremony is a full-screen camera scan that keeps the secret off
 * the clipboard; this mock build stands a paste box in for the camera.
 */
export function QrImportModal({
  open,
  onClose,
  onImport,
}: {
  open: boolean
  onClose: () => void
  onImport: (payload: string) => Promise<void>
}) {
  const [payload, setPayload] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const submit = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await onImport(payload)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Import your master secret" width={480}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Callout tone="warning" title="Keep it off the screen">
          Your master secret is your money. Never screenshot it, never paste it anywhere but here.
          On the phone, use Settings, then Recovery, then Show recovery QR.
        </Callout>
        <TextField
          label="Master secret"
          value={payload}
          onChange={setPayload}
          placeholder="zkmoney-secret-v1:…"
          autoFocus
          error={error}
        />
        <PrimaryGradientButton
          title={busy ? "Deriving your keys…" : "Import"}
          isLoading={busy}
          isDisabled={!payload.trim()}
          onClick={submit}
        />
      </div>
    </Modal>
  )
}
