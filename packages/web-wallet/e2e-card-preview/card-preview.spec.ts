import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, test, type BrowserContext, type Page } from "@playwright/test"

/**
 * Smoke test of the card tab on a deployed preview, driven as a brand-new user: a virtual passkey
 * creates an account that claims no deposit, then each card screen is recorded. It records every
 * step and goes on after a missing element. It fails only when the app does not load.
 *
 * Env: PREVIEW_URL, PREVIEW_USER / PREVIEW_PASSWORD (HTTP basic auth, when the preview has it),
 * OUT_DIR (screenshots and steps.md).
 */

const PREVIEW_URL = process.env.PREVIEW_URL ?? "https://wallet-pr-5484.dev.zk.money"
const OUT_DIR = resolve(process.env.OUT_DIR ?? "./card-preview-out")
const STEPS = join(OUT_DIR, "steps.md")
const FIRST_LOAD_MS = 90_000

mkdirSync(OUT_DIR, { recursive: true })

let counter = 0
const summary: string[] = []

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300)

async function texts(page: Page, selector: string): Promise<string[]> {
  try {
    const all = await page.locator(selector).allInnerTexts()
    return all.map(oneLine).filter(Boolean)
  } catch {
    return []
  }
}

/** Screenshot the page and append one line to steps.md. Never throws. */
async function record(page: Page, name: string, note = ""): Promise<void> {
  counter += 1
  const file = `${String(counter).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`
  try {
    await page.screenshot({ path: join(OUT_DIR, file), fullPage: true })
  } catch (error) {
    note += ` (screenshot failed: ${oneLine(String(error))})`
  }
  const headings = await texts(page, "h1, h2, h3, [role=heading]")
  const alerts = await texts(
    page,
    "[role=alert], [role=status], [aria-live], [data-testid*=error i], [class*=toast i], [class*=error i]",
  )
  const line =
    `- ${counter}. **${name}** | ${page.url()} | headings: ${headings.join(" / ") || "none"}` +
    ` | alerts/errors/toasts: ${alerts.join(" / ") || "none"}` +
    (note ? ` | ${note}` : "") +
    ` | ${file}\n`
  appendFileSync(STEPS, line)
  console.log(line.trim())
}

/** Run one step. A failure is recorded and the run goes on. Returns whether it worked. */
async function step(page: Page, name: string, action: () => Promise<void>): Promise<boolean> {
  try {
    await action()
    await record(page, name)
    return true
  } catch (error) {
    const why = oneLine(String((error as Error).message ?? error))
    summary.push(`FAILED ${name}: ${why}`)
    await record(page, `${name} (failed)`, `failure: ${why}`)
    return false
  }
}

async function addVirtualAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      defaultBackupEligibility: false,
      defaultBackupState: false,
      automaticPresenceSimulation: true,
    },
  })
}

function randomHandle(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz"
  let out = "cp"
  for (let i = 0; i < 8; i++) out += letters[Math.floor(Math.random() * letters.length)]
  return out
}

test("card tab as a brand-new user", async ({ browser }) => {
  writeFileSync(STEPS, `# Card preview run\n\nURL: ${PREVIEW_URL}\nStarted: ${new Date().toISOString()}\n\n`)
  const handle = randomHandle()
  const user = process.env.PREVIEW_USER
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...(user
      ? { httpCredentials: { username: user, password: process.env.PREVIEW_PASSWORD ?? "" } }
      : {}),
  })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(oneLine(error.message)))
  // Each Card API and simulator call, with its status: the card tab's setup depends on them.
  page.on("response", (response) => {
    const url = response.url()
    if (/card-(api|sim)\./.test(url))
      pageErrors.push(`card call: ${response.request().method()} ${url.replace(/^https?:\/\/[^/]+/, "")} -> ${response.status()}`)
  })
  page.on("requestfailed", (request) => {
    if (/card-(api|sim)\./.test(request.url()))
      pageErrors.push(`card call failed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`)
  })
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${oneLine(message.text())}`)
  })

  // 1. Open the app. This is the one step that fails the test.
  let loaded = false
  try {
    const response = await page.goto(`${PREVIEW_URL}/claim/${handle}`, { timeout: 60_000 })
    if (response?.status() === 401) {
      summary.push(
        "BLOCKED: the preview answers 401. Set PREVIEW_USER and PREVIEW_PASSWORD (basic auth).",
      )
    } else {
      await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
        timeout: FIRST_LOAD_MS,
      })
      loaded = true
    }
  } catch (error) {
    summary.push(`FAILED open app: ${oneLine(String(error))}`)
  }
  await record(page, "open app", loaded ? `handle ${handle}` : "app did not load")
  if (!loaded) {
    appendFileSync(STEPS, `\n## Summary\n\n${summary.map((s) => `- ${s}`).join("\n")}\n`)
    await context.close()
    expect(loaded, "the app must load").toBe(true)
    return
  }

  await addVirtualAuthenticator(context, page)

  // 2. Create the account with a passkey. No deposit is claimed.
  await step(page, "unlock access", async () => {
    await page.getByTestId("unlock-access").click({ timeout: 30_000 })
    await expect(
      page.getByRole("heading", { name: /^(Activate account|Get instant access)$/ }),
    ).toBeVisible({ timeout: 60_000 })
  })
  await step(page, "start passkey creation", async () => {
    await page.getByRole("button", { name: /^Deposit/ }).click({ timeout: 30_000 })
    // A laptop holds at the phone steps first. The repo's specs pick "phone" and press on.
    const proceed = page.getByTestId("phone-steps-continue")
    if (await proceed.isVisible({ timeout: 60_000 }).catch(() => false)) {
      const sheet = page.getByTestId("phone-steps")
      const trigger = page.getByTestId("phone-steps-choice")
      if ((await sheet.getAttribute("data-choice")) !== "phone" && (await trigger.isVisible())) {
        await trigger.click()
        await page.getByTestId("phone-steps-option-phone").click()
      }
      await proceed.click()
    }
  })
  await step(page, "passkey ready", async () => {
    await page.getByTestId("signup-ready-continue").click({ timeout: 120_000 })
  })

  // 3. Reach home. A signup opens the activation deposit sheet; record it and close it.
  await step(page, "home or activation deposit", async () => {
    await page
      .getByTestId("activation-deposit")
      .waitFor({ timeout: 120_000 })
  })
  const dialog = page.locator("dialog[open]")
  if (await dialog.count()) {
    await page.keyboard.press("Escape").catch(() => {})
    await page.waitForTimeout(1_000)
  }
  const consent = page.getByRole("heading", { name: "Help improve zk.money" })
  if (await consent.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "No thanks" }).click().catch(() => {})
  }
  await record(page, "home")

  // 4. Open the Card tab from the navigation, else by URL.
  const opened = await step(page, "open card tab", async () => {
    const nav = page.getByRole("link", { name: /^card$/i }).or(page.getByRole("button", { name: /^card$/i }))
    if (await nav.first().isVisible({ timeout: 10_000 }).catch(() => false)) {
      await nav.first().click()
    } else {
      summary.push("NOTE: no Card entry in the navigation; opened /card by URL")
      await page.goto(`${PREVIEW_URL}/card`)
    }
    await page.getByTestId("card").waitFor({ timeout: 60_000 })
  })

  // 5. Walk what the card tab offers. Click each safe primary control once, record, and stop at
  // the first screen that needs funds or fails.
  if (opened) {
    await page.waitForTimeout(5_000)
    await record(page, "card tab settled")
    const safe = /^(get a card|get started|apply|continue|next|start|set up|setup|verify|accept|agree|unlock card|send application)/i
    const stop = /fund|deposit|add funds|top up|pay|send|confirm payment/i
    for (let i = 0; i < 6; i++) {
      const buttons = page.getByTestId("card").getByRole("button")
      const names = (await buttons.allInnerTexts().catch(() => [])).map(oneLine).filter(Boolean)
      summary.push(`card screen ${i + 1} buttons: ${names.join(" | ") || "none"}`)
      const target = names.find((n) => safe.test(n) && !stop.test(n))
      if (!target) {
        const needsFunds = names.find((n) => stop.test(n))
        summary.push(
          needsFunds
            ? `STOP: next control "${needsFunds}" needs funds. No funds were sent.`
            : "STOP: no further safe control on the card screen.",
        )
        break
      }
      // The application form: a test phone, a test email, and the dev KYC token that the simulator approves.
      for (const [label, value] of [
        ["Phone", "+447700900123"],
        ["Email", "card-smoke@example.com"],
        ["Identity check token", "approve-smoke"],
      ] as const) {
        const field = page.getByTestId("card").getByLabel(label)
        if ((await field.count()) > 0 && !(await field.first().inputValue().catch(() => "x")))
          await field.first().fill(value).catch(() => undefined)
      }
      const clicked = await step(page, `card: ${target}`, async () => {
        await page.getByTestId("card").getByRole("button", { name: target }).first().click({ timeout: 10_000 })
        // Unlock signs with the passkey, and the application waits for the provider: give each step time.
        await page.waitForTimeout(15_000)
      })
      if (!clicked) {
        summary.push(`STOP: control "${target}" failed.`)
        break
      }
    }
  }

  if (pageErrors.length) summary.push(`page errors: ${[...new Set(pageErrors)].slice(0, 10).join(" || ")}`)
  appendFileSync(STEPS, `\n## Summary\n\n${summary.map((s) => `- ${s}`).join("\n") || "- no problems"}\n`)
  await context.close()
})
