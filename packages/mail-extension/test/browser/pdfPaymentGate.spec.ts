import { expect, test } from "@playwright/test"
import { PDF_PROOF_REVISION } from "../../src/prove/queue/store"
import { loadExtension } from "./harness"

test("retrying the PDF proof cannot duplicate an in-flight payment request", async () => {
  const ext = await loadExtension()
  const id = "pdf-payment-request-gate"
  const job = {
    id,
    pdfRevision: PDF_PROOF_REVISION,
    status: "running",
    note: "proving",
    done: 1,
    total: 10,
    startedAt: Date.now(),
    resultBytes: 0,
  }
  try {
    await ext.worker.evaluate(async ({ id, job }) => {
      await chrome.storage.local.clear()
      await chrome.storage.local.set({ [`prove.job.${id}`]: job })
    }, { id, job })
    const page = await ext.context.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    await page.addInitScript(({ id, job }) => {
      const requests: string[] = []
      Object.assign(window, { testRequests: requests })
      // Stop before filing or paying anything. An accidental service request is a test failure.
      globalThis.fetch = async () => {
        requests.push("UNEXPECTED_FETCH")
        throw new Error("this synthetic test must not contact a payment service")
      }
      chrome.runtime.sendMessage = (async (message: { type: string }) => {
        requests.push(message.type)
        if (message.type === "VERIFY_MESSAGE") return { ok: true, data: {
          id, aligned: true, signed: true, payeeDomain: "supplier.example",
          bodyHash: btoa("\0".repeat(32)),
          amount: { value: "10.00", currency: "EUR", source: "pdf" },
          iban: "DE89370400440532013000", payoutSource: "pdf",
        } }
        if (message.type === "RAW_MESSAGE") {
          return new Promise((_resolve, reject) => {
            Object.assign(window, {
              rejectRawMessage: () => reject(new Error("synthetic message read stopped")),
            })
          })
        }
        if (message.type === "PROVE_START") {
          const queued = { ...job, status: "queued" }
          await chrome.storage.local.set({ [`prove.job.${id}`]: queued })
          return { ok: true, data: queued }
        }
        throw new Error(`Unexpected request: ${message.type}`)
      }) as typeof chrome.runtime.sendMessage
    }, { id, job })
    await page.goto(`chrome-extension://${ext.extensionId}/pay.html#${id}`)
    await expect(page.locator("#prove-status")).toHaveAttribute("data-lane", "running")
    await page.locator("#pay-service").click()
    const requests = () => page.evaluate(
      () => (window as unknown as { testRequests: string[] }).testRequests,
    )
    await expect.poll(requests).toEqual(["VERIFY_MESSAGE", "RAW_MESSAGE"])
    await expect(page.locator("#pay-service")).toBeDisabled()

    // The payment request remains unresolved while the independent invoice proof fails/retries.
    await ext.worker.evaluate(async ({ id, job }) => {
      await chrome.storage.local.set({
        [`prove.job.${id}`]: { ...job, status: "failed", error: "synthetic transient proof failure" },
      })
    }, { id, job })
    await expect(page.locator("#prove-status")).toHaveAttribute("data-lane", "stopped")
    await expect(page.locator("#pay-service")).toBeDisabled()
    await page.getByRole("button", { name: "Prove again in this browser" }).click()
    await expect.poll(requests).toEqual(["VERIFY_MESSAGE", "RAW_MESSAGE", "PROVE_START"])
    await expect(page.locator("#prove-status")).toHaveAttribute("data-lane", "running")
    await expect(page.locator("#payout-status")).toHaveText("Payout pending")
    await expect(page.locator("#pay-service")).toBeDisabled()

    // A programmatic click also has to respect the in-flight guard, irrespective of DOM disabled.
    await page.locator("#pay-service").dispatchEvent("click")
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(await requests()).toEqual(["VERIFY_MESSAGE", "RAW_MESSAGE", "PROVE_START"])

    // Only completion of the payment request can release its guard for a later genuine retry.
    await page.evaluate(() => (window as unknown as { rejectRawMessage: () => void }).rejectRawMessage())
    await expect(page.locator("#pay-service")).toHaveText("Try again")
    await expect(page.locator("#pay-service")).toBeEnabled()
    expect(await requests()).toEqual(["VERIFY_MESSAGE", "RAW_MESSAGE", "PROVE_START"])
    expect(errors).toEqual([])
  } finally {
    await ext.close()
  }
})
