import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"
import {
  extractAndPreflightInvoice,
  type InvoiceProofPreflight,
} from "../src/invoice/evidenceAdapter"

declare global {
  interface Window {
    invoiceEvidenceResult?: InvoiceProofPreflight
  }
}
const input = document.querySelector<HTMLInputElement>("#invoice")!
const status = document.querySelector<HTMLElement>("#status")!
const output = document.querySelector<HTMLElement>("#evidence")!
input.addEventListener("change", async () => {
  const file = input.files?.[0]
  if (!file) return
  input.disabled = true
  status.textContent = "Reading locally…"
  output.textContent = ""
  delete window.invoiceEvidenceResult
  const worker = new Worker(workerUrl, { type: "module" })
  try {
    const result = await extractAndPreflightInvoice(new Uint8Array(await file.arrayBuffer()), {
      pdf: { worker },
    })
    window.invoiceEvidenceResult = result
    status.textContent =
      result.status +
      ": " +
      result.classified.evidence.candidates.length +
      " candidates; no payment authorized."
    output.textContent = JSON.stringify(
      result,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2,
    )
  } catch (error) {
    status.textContent =
      "Review required: " + (error instanceof Error ? error.message : "PDF extraction failed")
  } finally {
    worker.terminate()
    input.disabled = false
  }
})
