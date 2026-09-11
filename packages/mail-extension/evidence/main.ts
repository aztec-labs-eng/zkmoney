import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"
import { mountAnnotations } from "./annotations"
import {
  createLinearInvoiceClassifier,
  type InvoiceEvidenceClassifier,
} from "@obsidion/front-core/invoice-evidence"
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
const annotations = document.querySelector<HTMLElement>("#annotations")!
const modelInput = document.querySelector<HTMLInputElement>("#model")!
const baselineButton = document.querySelector<HTMLButtonElement>("#baseline")!
const modelStatus = document.querySelector<HTMLElement>("#model-status")!
let model: InvoiceEvidenceClassifier | undefined
let invalidModel = false

const clearResult = () => {
  output.textContent = ""
  annotations.textContent = "Choose a PDF first."
  delete window.invoiceEvidenceResult
}

async function inspect() {
  const file = input.files?.[0]
  if (!file || invalidModel) return
  input.disabled = true
  modelInput.disabled = true
  baselineButton.disabled = true
  status.textContent = "Reading locally…"
  clearResult()
  const worker = new Worker(workerUrl, { type: "module" })
  try {
    const result = await extractAndPreflightInvoice(new Uint8Array(await file.arrayBuffer()), {
      pdf: { worker },
      model,
    })
    window.invoiceEvidenceResult = result
    mountAnnotations(annotations, result.classified.evidence)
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
    modelInput.disabled = false
    baselineButton.disabled = false
  }
}

input.addEventListener("change", inspect)
modelInput.addEventListener("change", async () => {
  const file = modelInput.files?.[0]
  if (!file) return
  clearResult()
  input.disabled = true
  modelInput.disabled = true
  baselineButton.disabled = true
  invalidModel = true
  model = undefined
  try {
    if (file.size > 16 * 1024 * 1024) throw new Error("Model size limit")
    model = createLinearInvoiceClassifier(JSON.parse(await file.text()))
    invalidModel = false
    modelStatus.textContent = `Loaded local classifier: ${model.id}. Scores are uncalibrated.`
    status.textContent = "Choose a PDF to inspect with this classifier."
  } catch {
    modelStatus.textContent = "Invalid model file. Load a supported model or choose the baseline."
    status.textContent = "No invoice result is available."
  } finally {
    input.disabled = invalidModel
    modelInput.disabled = false
    baselineButton.disabled = false
  }
  if (!invalidModel) await inspect()
})
baselineButton.addEventListener("click", async () => {
  model = undefined
  invalidModel = false
  modelInput.value = ""
  input.disabled = false
  modelStatus.textContent = "Using the hand-seeded baseline classifier."
  status.textContent = "Choose a PDF to inspect its evidence."
  clearResult()
  await inspect()
})
