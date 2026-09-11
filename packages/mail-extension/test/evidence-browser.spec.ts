import { expect, test } from "@playwright/test"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"

test("a real browser extracts and classifies a local PDF without transmitting its contents", async ({
  page,
}) => {
  const remote: string[] = []
  const uploads: string[] = []
  page.on("request", (request) => {
    if (!request.url().startsWith("http://127.0.0.1:4179/") && !request.url().startsWith("blob:"))
      remote.push(request.url())
    if (request.method() !== "GET") uploads.push(request.method() + " " + request.url())
  })
  await page.goto("/")
  const bytes = makeSyntheticPdf([
    "Supplier: Example Test Ltd",
    "Amount Due GBP 125.00",
    "IBAN: GB82 WEST 1234 5698 7654 32",
  ])
  await page
    .locator("#invoice")
    .setInputFiles({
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
  expect(remote).toEqual([])
  expect(uploads).toEqual([])
})
