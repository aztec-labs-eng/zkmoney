import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { SEMANTIC_LABELS } from "@obsidion/front-core/invoice-evidence"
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

test("local model loading and reviewed annotation export preserve evidence and stay offline", async ({
  page,
  context,
}) => {
  const unexpected: string[] = []
  context.on("request", (request) => {
    if (
      request.method() !== "GET" ||
      (!request.url().startsWith("http://127.0.0.1:4179/") && !request.url().startsWith("blob:"))
    )
      unexpected.push(request.method() + " " + request.url())
  })
  await page.goto("/")
  await page.locator("#invoice").setInputFiles({
    name: "synthetic-review.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(
      makeSyntheticPdf([
        "Supplier: Fable Example Ltd",
        "Amount Due GBP 125.00",
        "IBAN: GB82 WEST 1234 5698 7654 32",
      ]),
    ),
  })
  await expect(page.locator("#status")).toContainText("proof-preflight", { timeout: 30_000 })
  const snapshot = () =>
    page.evaluate(() => {
      const result = (window as any).invoiceEvidenceResult
      return {
        model: result.classified.model,
        records: JSON.stringify(result.records, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
        candidates: JSON.stringify(result.classified.evidence.candidates),
        count: result.classified.evidence.candidates.length,
        classifications: result.classified.classifications.length,
        authorized: result.settlementAuthorized,
      }
    })
  const before = await snapshot()
  // Explicit numeric fixture tests loading and the trust boundary, not trained-model accuracy.
  const labels = [...SEMANTIC_LABELS.money]
  const artifact = {
    schemaVersion: 1,
    featureVersion: "invoice-context-hash-v1",
    id: "synthetic-browser-model-v1",
    featureDimensions: 128,
    policy: { minimumProbability: 0.7, minimumMargin: 0.2 },
    heads: {
      money: {
        labels,
        trainedLabels: ["AMOUNT_DUE", "TAX"],
        sampleCount: 2,
        weights: labels.map(() => Array(128).fill(0)),
        bias: labels.map((label) => (label === "AMOUNT_DUE" ? 6 : 0)),
      },
    },
  }
  await page.locator("#model").setInputFiles({
    name: "synthetic-model.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(artifact)),
  })
  await expect(page.locator("#model-status")).toContainText(artifact.id)
  await expect(page.locator("#status")).toContainText("no payment authorized", { timeout: 30_000 })
  const after = await snapshot()
  expect(after.model).toBe(artifact.id)
  expect(after.records).toBe(before.records)
  expect(after.candidates).toBe(before.candidates)
  expect(after.classifications).toBe(after.count)
  expect(after.authorized).toBe(false)

  await page.getByText("Label candidates for local evaluation", { exact: true }).click()
  await expect(page.getByLabel("Reviewed semantic label")).toHaveValue("")
  await page.getByLabel("Reviewed semantic label").selectOption("AMOUNT_DUE")
  await page.getByRole("button", { name: "Save reviewed label", exact: true }).click()
  await page.getByLabel("Supplier and template group").fill("synthetic-template-review")
  await page.getByLabel("Labels reviewed against invoice").check()
  const downloaded = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export local annotations", exact: true }).click()
  const downloadPath = await (await downloaded).path()
  if (!downloadPath) throw new Error("Missing synthetic annotation download")
  const data = JSON.parse(await readFile(downloadPath, "utf8"))
  expect(data.documents).toHaveLength(1)
  expect(data.documents[0].provenance).toBe("reviewed")
  expect(data.documents[0].split).toBe("development")
  expect(data.documents[0].labels).toHaveLength(1)
  expect(data.documents[0].labels[0].label).toBe("AMOUNT_DUE")
  expect(data.documents[0].candidates).toHaveLength(after.count)
  expect(data.documents[0].contexts).toHaveLength(after.count)

  await page.locator("#model").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  })
  await expect(page.locator("#model-status")).toContainText("Invalid model file")
  await expect(page.locator("#invoice")).toBeDisabled()
  expect(await page.evaluate(() => (window as any).invoiceEvidenceResult)).toBeUndefined()
  await page.getByRole("button", { name: "Use baseline classifier", exact: true }).click()
  await expect(page.locator("#status")).toContainText("proof-preflight", { timeout: 30_000 })
  expect((await snapshot()).records).toBe(before.records)
  expect(unexpected).toEqual([])
})
