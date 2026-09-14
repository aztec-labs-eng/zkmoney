import { test, expect, chromium } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { fromPublicInputs } from "../../src/prove/tree/claim"
import { CLAIM_FIELDS } from "../../src/prove/tree/constants"
import { PDF_PROOF_REVISION } from "../../src/prove/queue/store"
import { loadExtension } from "./harness"

for (const staleWorker of [false, true])
  test(
    staleWorker
      ? "an older background worker prompts an extension reload instead of repeating a saved PDF error"
      : "a failed objects proof is shown instead of marking the PDF invoice proved",
    async () => {
      const dist = resolve("dist")
      const profile = await mkdtemp(`${tmpdir()}/invoice-pdf-status-test-`)
      const context = await chromium.launchPersistentContext(profile, {
        channel: "chromium",
        headless: true,
        args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--no-sandbox"],
      })
      try {
        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))
        const extensionId = new URL(worker.url()).host
        const claim = fromPublicInputs(Array(CLAIM_FIELDS).fill("0x0"))
        await worker.evaluate(
          async ({ claim, revision }) => {
            await chrome.storage.local.set({
              "prove.job.pdf-status-test": {
                id: "pdf-status-test",
                pdfRevision: revision,
                status: "done",
                resultBytes: 100,
                startedAt: 1,
                finishedAt: 60001,
              },
              "prove.result.pdf-status-test": {
                id: "pdf-status-test",
                leaves: [{ claim }],
                attachment: {
                  stream: {
                    proved: true,
                    proof: {
                      seams: { verifies: true, decodedBytes: true, window: true, closed: true },
                    },
                  },
                  pages: { proved: true, proof: { open: [], roots: [{}], budget: 4 } },
                  objects: { proved: false, refusal: "an indirect /Annots is unsupported" },
                },
              },
            })
          },
          { claim, revision: staleWorker ? undefined : PDF_PROOF_REVISION },
        )
        const page = await context.newPage()
        await page.addInitScript((staleWorker) => {
          chrome.runtime.sendMessage = (async (message: { type: string }) => {
            if (staleWorker && message.type === "PROVE_START") {
              return { ok: true, data: { id: "pdf-status-test", status: "done" } }
            }
            if (message.type !== "VERIFY_MESSAGE")
              throw new Error(`Unexpected request: ${message.type}`)
            return {
              ok: true,
              data: {
                id: "pdf-status-test",
                aligned: true,
                signed: true,
                payeeDomain: "supplier.example",
                bodyHash: btoa("\0".repeat(32)),
                amount: { value: "10.00", currency: "EUR", source: "pdf" },
                iban: "DE89370400440532013000",
                payoutSource: "pdf",
              },
            }
          }) as typeof chrome.runtime.sendMessage
        }, staleWorker)
        await page.goto(`chrome-extension://${extensionId}/pay.html#pdf-status-test`)
        if (staleWorker) {
          await expect(page.locator("#prove-status")).toContainText(
            "Reload the extension in chrome://extensions",
          )
          await expect(page.locator("#prove-status")).toHaveAttribute("data-lane", "stopped")
          await expect(page.locator("#prove-again")).toBeDisabled()
          return
        }
        await expect(page.locator("#prove-status")).toContainText(
          "PDF objects: an indirect /Annots is unsupported",
        )
        await expect(page.locator("#prove-status")).toContainText(
          "complete signed-body file binding",
        )
        await expect(page.locator("#prove-status")).toContainText("authenticate every PDF page")
        await expect(page.locator("#rows .mark[data-mark=proved]")).toHaveCount(0)
        await expect(page.locator("#prove-status")).toHaveAttribute("data-lane", "stopped")
        await expect(page.locator("#step-proved")).toHaveAttribute("data-state", "failed")
        await expect(page.locator("#payout-status")).toHaveText("Payout blocked: invoice proof unavailable")
        await expect(page.locator("#pay-service")).toBeDisabled()
        await expect(page.locator("#step-funded .step-name")).toHaveText("Payment")
        await expect(page.locator("#pay-service-link")).toBeHidden()
      } finally {
        await context.close()
        await rm(profile, { recursive: true, force: true })
      }
    },
  )

for (const savedFailure of [false, true])
  test(`a MIME preflight refusal blocks payment and retries (${savedFailure ? "saved failure" : "no job"})`, async () => {
    const ext = await loadExtension()
    const id = "unsupported-pdf-envelope"
    const reason = "the PDF proof requires one empty text part and one PDF, with no additional MIME parts or epilogue"
    try {
      await ext.worker.evaluate(async ({ id, reason, savedFailure }) => {
        await chrome.storage.local.clear()
        await chrome.storage.local.set({
          "prover.config": { where: "remote", baseUrl: "http://localhost:8066" },
          ...(savedFailure ? {
            [`prove.job.${id}`]: {
              id, status: "failed", error: `the prover at localhost:8066 stopped: ${reason}`,
            },
          } : {}),
        })
      }, { id, reason, savedFailure })
      const page = await ext.context.newPage()
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(error.message))
      await page.addInitScript(({ id, reason }) => {
        const requests: string[] = []
        Object.assign(window, { testRequests: requests })
        chrome.runtime.sendMessage = (async (message: { type: string }) => {
          requests.push(message.type)
          if (message.type !== "VERIFY_MESSAGE") throw new Error(`Unexpected request: ${message.type}`)
          return { ok: true, data: {
            id, aligned: true, signed: true, payeeDomain: "supplier.example",
            bodyHash: btoa("\0".repeat(32)),
            amount: { value: "10.00", currency: "EUR", source: "pdf" },
            iban: "DE89370400440532013000", payoutSource: "pdf",
            provability: { level: "none", reasons: [reason] },
          } }
        }) as typeof chrome.runtime.sendMessage
      }, { id, reason })
      await page.goto(`chrome-extension://${ext.extensionId}/pay.html#${id}`)
      await expect(page.locator("#prove-status")).toHaveText(`Invoice proof unavailable: ${reason}`)
      await expect(page.locator("#payout-status")).toHaveText("Payout blocked: invoice proof unavailable")
      await expect(page.locator("#rows dt", { hasText: /^Payout$/ }).locator("+ dd")).toContainText("Blocked by invoice proof")
      await expect(page.locator("#step-proved")).toHaveAttribute("data-state", "failed")
      await expect(page.locator("#pay-service")).toBeDisabled()
      await expect(page.locator("#prove-again")).toBeHidden()
      await expect(page.locator("#rows .mark[data-mark=proved]")).toHaveCount(0)
      await expect(page.locator("#amount")).toHaveText("EUR 10.00")
      // Even a directly dispatched event cannot bypass the refusal and file/pay the message.
      await page.locator("#pay-service").dispatchEvent("click")
      expect(await page.evaluate(() => (window as unknown as { testRequests: string[] }).testRequests)).toEqual(["VERIFY_MESSAGE"])
      expect(await ext.worker.evaluate(async () => (await chrome.storage.local.get("prover.config"))["prover.config"])).toEqual({ where: "remote", baseUrl: "http://localhost:8066" })
      expect(errors).toEqual([])
    } finally {
      await ext.close()
    }
  })
