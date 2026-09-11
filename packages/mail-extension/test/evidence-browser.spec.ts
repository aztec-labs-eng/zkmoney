import { expect, test } from "@playwright/test"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"

test("a real browser extracts and classifies a local PDF without transmitting its contents", async ({
  page,
  context,
}) => {
  const remote: string[] = []
  const uploads: string[] = []
  const workers: string[] = []
  const workerResponses: { url: string; status: number }[] = []
  // BrowserContext also observes requests initiated by dedicated PDF.js workers.
  context.on("request", (request) => {
    if (!request.url().startsWith("http://127.0.0.1:4179/") && !request.url().startsWith("blob:"))
      remote.push(request.url())
    if (request.method() !== "GET") uploads.push(request.method() + " " + request.url())
  })
  page.on("worker", (worker) => workers.push(worker.url()))
  context.on("response", (response) => {
    if (new URL(response.url()).pathname.includes("pdf.worker.min-"))
      workerResponses.push({ url: response.url(), status: response.status() })
  })
  await page.goto("/")
  const bytes = makeSyntheticPdf([
    "Supplier: Example Test Ltd",
    "Amount Due GBP 125.00",
    "IBAN: GB82 WEST 1234 5698 7654 32",
  ])
  await page.locator("#invoice").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  })
  await expect(page.locator("#status")).toContainText("proof-preflight", { timeout: 30_000 })
  const result = await page.evaluate(() => {
    const value = (
      window as unknown as {
        invoiceEvidenceResult: {
          amount: { minor: string }
          settlementAuthorized: boolean
          classified: {
            evidence: { tokens: unknown[]; candidates: unknown[] }
            classifications: unknown[]
          }
        }
      }
    ).invoiceEvidenceResult
    return {
      minor: value.amount.minor,
      authorized: value.settlementAuthorized,
      tokens: value.classified.evidence.tokens.length,
      candidates: value.classified.evidence.candidates.length,
      labels: value.classified.classifications.length,
    }
  })
  expect(result.minor).toBe("12500")
  expect(result.authorized).toBe(false)
  expect(result.tokens).toBeGreaterThan(0)
  expect(result.candidates).toBe(result.labels)
  expect(workers).toHaveLength(1)
  expect(workers[0]).toMatch(/^http:\/\/127\.0\.0\.1:4179\/assets\/pdf\.worker\.min-[^/]+\.mjs$/)
  expect(workerResponses).toEqual([{ url: workers[0], status: 200 }])
  expect(remote).toEqual([])
  expect(uploads).toEqual([])
})
