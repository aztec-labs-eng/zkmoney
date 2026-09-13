import { test, expect, chromium } from "@playwright/test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

test("the built extension hands a PDF proof to the wallet and receives its completion", async () => {
  const dist = resolve("dist")
  const manifest = JSON.parse(await readFile(`${dist}/manifest.json`, "utf8"))
  const walletUrl = manifest.externally_connectable.matches[0].replace(/\*$/, "invoice-pay") as string
  const profile = await mkdtemp(`${tmpdir()}/invoice-handoff-test-`)
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--no-sandbox"],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))
    const extensionId = new URL(worker.url()).host
    const id = "a".repeat(48),
      token = "b".repeat(48)
    await worker.evaluate(
      async ({ id, token }) => {
        await chrome.storage.session.set({
          [`invoice.handoff.${id}`]: {
            token,
            expiresAt: Date.now() + 60000,
            fragment: "fragment",
            sent: null,
            invoice: { pageRootCount: 2, capsules: [{ slot: 65536, fields: ["0x123"] }] },
            payout: { proofFields: ["0x456"] },
          },
        })
      },
      { id, token },
    )
    const page = await context.newPage()
    await page.route(`${new URL(walletUrl).origin}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Wallet handoff test</title>" }),
    )
    await page.goto(walletUrl)
    const request = (type: string, extra = {}) =>
      page.evaluate(
        ({ extensionId, id, token, type, extra }) =>
          new Promise((resolve, reject) => {
            chrome.runtime.sendMessage(extensionId, { type, id, token, ...extra }, (response) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message))
              else resolve(response)
            })
          }),
        { extensionId, id, token, type, extra },
      )
    expect(await request("INVOICE_HANDOFF_READ")).toMatchObject({
      value: { invoice: { pageRootCount: 2, capsules: [{ slot: 65536, fields: ["0x123"] }] } },
    })
    expect(await request("INVOICE_HANDOFF_SENT", { txHash: "0xabc", escrowAddress: "0xdef" })).toEqual({
      value: { ok: true },
    })
    expect(await request("INVOICE_HANDOFF_READ")).toMatchObject({
      value: { sent: { txHash: "0xabc", escrowAddress: "0xdef" } },
    })
    expect(await request("INVOICE_HANDOFF_READ", { token: "wrong" })).toEqual({ error: "Unknown payment link" })
  } finally {
    await context.close()
    await rm(profile, { recursive: true, force: true })
  }
})
