// Browser-test harness; this module is never imported by the application.
import { useState } from "react"
import { createRoot } from "react-dom/client"
import { Modal } from "../../../src/ui/Modal"

function Probe() {
  const [open, setOpen] = useState(false)
  const [nested, setNested] = useState(false)
  const [busy, setBusy] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>Open probe</button>
    <button>Background probe</button>
    {open && <Modal title="Outer probe" onClose={busy ? undefined : () => setOpen(false)}>
      <button onClick={() => setNested(true)}>Open nested probe</button>
      <button onClick={() => setBusy(!busy)}>{busy ? "Finish probe" : "Hold probe"}</button>
      {nested && <Modal title="Inner probe" onClose={() => setNested(false)}><button>Inner action</button></Modal>}
    </Modal>}
  </>
}
export function mountDialogProbe() {
  const host = document.createElement("div")
  document.body.append(host)
  createRoot(host).render(<Probe />)
}
