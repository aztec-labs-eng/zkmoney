import { test, expect, chromium } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { fromPublicInputs } from "../../src/prove/tree/claim"
import { CLAIM_FIELDS } from "../../src/prove/tree/constants"
import { PDF_PROOF_REVISION } from "../../src/prove/queue/store"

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
        await expect(page.locator("#step-funded .step-name")).toHaveText("Payment")
        await expect(page.locator("#pay-service-link")).toBeHidden()
      } finally {
        await context.close()
        await rm(profile, { recursive: true, force: true })
      }
    },
  )
