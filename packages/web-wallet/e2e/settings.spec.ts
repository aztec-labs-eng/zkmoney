import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "./helpers"

// Settings (ULT-683): the modal over Home — identity block, feedback promo card, the
// General / Others / Socials row groups, the two submission forms and the logout confirm.
// Onboards once against the local stack; the submissions hit the fake ingest origin baked by
// playwright.config.ts and are intercepted here, so no server runs.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
}

/** Intercept the ingest's /error-reports (incl. CORS preflights). */
async function interceptReports(
  page: Page,
  onPost: (body: Record<string, unknown>) => void,
  status: () => number,
) {
  await page.route("**/error-reports", async (route) => {
    const req = route.request()
    if (req.method() === "POST") onPost(req.postDataJSON() as Record<string, unknown>)
    await route.fulfill({ status: req.method() === "POST" ? status() : 204, headers: CORS })
  })
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Settings" }).first().click()
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
}

test("settings modal: rows, toggles, copy, forms, external links, logout", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT + 300_000)
  const handle = `set${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const reports: Record<string, unknown>[] = []
  let reportStatus = 204
  await interceptReports(
    page,
    (body) => reports.push(body),
    () => reportStatus,
  )

  const address = await onboard(page, handle, FLOW_TIMEOUT)

  // Seed one settled transaction (the local-first store Home reads) so the hide-balance
  // masking scope is observable: the balance masks, the card amount must not.
  await page.evaluate((txKey) => {
    localStorage.setItem(
      txKey,
      JSON.stringify([
        {
          action: "send",
          token: { name: "zkUSD", symbol: "zkUSD", amount: 45, price: 1 },
          to: "cyphergirl",
          timestamp: Date.now() - 60_000,
          status: "success",
          txHash: `0x${"11".repeat(32)}`,
        },
      ]),
    )
  }, "obsidion.obsidion_transactions")
  await page.reload()
  // The MSK is memory-only, so a refreshed session lands on the unlock gate.
  await page.getByRole("button", { name: "Unlock with passkey" }).click({ timeout: 360_000 })
  await expect(page.getByText("Total private balance")).toBeVisible({ timeout: FLOW_TIMEOUT })

  // ── Structure and copy ──
  await openSettings(page)
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await expect(dialog.getByText(`@${handle}`)).toBeVisible()
  await expect(dialog.getByText(".zk.money", { exact: true })).toBeVisible()
  await expect(dialog.getByText("Help us improve zk.money")).toBeVisible()
  await expect(dialog.getByText("How do you find the wallet?")).toBeVisible()
  for (const section of ["General", "Others", "Socials"]) {
    await expect(dialog.getByText(section, { exact: true })).toBeVisible()
  }
  for (const label of [
    "Hide balance",
    "Share anonymous usage data",
    "Tag",
    "L2 address",
    "Network",
    "Report a bug",
    "FAQs",
    "Follow us on X",
  ]) {
    await expect(dialog.getByText(label, { exact: true })).toBeVisible()
  }
  // Network renders the live network of the stack under test, with no trailing affordance.
  await expect(dialog.getByTestId("settings-row-network")).toContainText("sandbox")
  // The version footer reflects the build (never empty, never a bare "V ").
  await expect(dialog.getByTestId("settings-version")).toHaveText(/^V \S+$/)

  // ── Trailing affordances are the contract ──
  const faqs = dialog.getByTestId("settings-row-faqs")
  await expect(faqs).toHaveAttribute("target", "_blank")
  await expect(faqs).toHaveAttribute("href", /faq/)
  const followX = dialog.getByTestId("settings-row-follow-x")
  await expect(followX).toHaveAttribute("target", "_blank")
  await expect(followX).toHaveAttribute("href", /x\.com/)

  // ── Toggle defaults ──
  const hideBalance = dialog.getByTestId("settings-row-hide-balance").getByRole("switch")
  await expect(hideBalance).toHaveAttribute("aria-checked", "false")
  // The usage-data toggle reflects the onboarding consent choice (helpers declined).
  const usageData = dialog.getByTestId("settings-row-usage-data").getByRole("switch")
  await expect(usageData).toHaveAttribute("aria-checked", "false")

  // Flipping usage data persists to the config key the analytics gate reads live.
  await usageData.click()
  await expect(usageData).toHaveAttribute("aria-checked", "true")
  expect(
    await page.evaluate(() => localStorage.getItem("obsidion.obsidion_config:analyticsConsent")),
  ).toBe("true")
  await usageData.click()
  await expect(usageData).toHaveAttribute("aria-checked", "false")
  expect(
    await page.evaluate(() => localStorage.getItem("obsidion.obsidion_config:analyticsConsent")),
  ).toBe("false")

  // ── Copy rows confirm in place and write the clipboard ──
  await dialog.getByTestId("settings-row-tag").getByText("Tag").click()
  await expect(dialog.getByTestId("settings-row-tag")).toContainText("Copied")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`@${handle}`)
  await dialog.getByTestId("settings-row-l2-address").getByText("L2 address").click()
  await expect(dialog.getByTestId("settings-row-l2-address")).toContainText("Copied")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address)

  // ── Hide balance masks the balance only ──
  await hideBalance.click()
  await expect(hideBalance).toHaveAttribute("aria-checked", "true")
  await page.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("dialog", { name: "Settings" })).not.toBeVisible()
  await expect(page.getByText(/^\$•+$/)).toBeVisible()
  // The seeded transaction card keeps its amount — masking is scoped to the balance.
  await expect(page.getByTestId("transaction-card").first()).toContainText("$45")
  await openSettings(page)
  await dialog.getByTestId("settings-row-hide-balance").getByRole("switch").click()

  // ── Report a bug ──
  await dialog.getByTestId("settings-row-report-bug").getByText("Report a bug").click()
  const bugModal = page.getByRole("dialog", { name: "Report a bug" })
  await expect(bugModal).toBeVisible()
  const submit = bugModal.getByRole("button", { name: "Submit" })
  await expect(submit).toBeDisabled()
  await bugModal.getByLabel("Describe the bug").fill("Balance not updating")

  // Attach a file: chip appears with the name and is removable.
  await bugModal.getByTestId("bug-attachment-input").setInputFiles({
    name: "shot.png",
    mimeType: "image/png",
    buffer: Buffer.from([137, 80, 78, 71]),
  })
  await expect(bugModal.getByTestId("bug-attachment-chip")).toContainText("shot.png")
  await bugModal.getByRole("button", { name: "Remove file" }).click()
  await expect(bugModal.getByTestId("bug-attachment-chip")).not.toBeVisible()
  await expect(bugModal.getByRole("button", { name: "Select file" })).toBeVisible()

  // A failed submit errors and preserves the text.
  reportStatus = 500
  await submit.click()
  await expect(bugModal.getByRole("alert")).toContainText("Couldn't send")
  await expect(bugModal.getByLabel("Describe the bug")).toHaveValue("Balance not updating")

  // A successful submit closes the form and confirms.
  reportStatus = 204
  await submit.click()
  await expect(bugModal).not.toBeVisible()
  await expect(page.getByText("Bug report sent — thank you!")).toBeVisible()

  // The silent context rode the payload — and nothing balance-shaped did.
  const bug = reports.find((r) => r.context === "bug-report")!
  expect(bug.message).toBe("Balance not updating")
  const detail = JSON.parse(bug.detail as string)
  expect(detail.network).toBe("sandbox")
  expect(detail.tag).toBe(`@${handle}`)
  expect(detail.l2_address).toBe(address)
  expect(detail.user_agent).toBeTruthy()
  expect(detail.app_version).toBeTruthy()
  // The silent context is a closed set — no balance or transaction data rides along.
  expect(Object.keys(detail).sort()).toEqual([
    "app_version",
    "l2_address",
    "network",
    "tag",
    "user_agent",
  ])

  // ── Feedback via the promo card ──
  await dialog.getByTestId("settings-promo-feedback").click()
  const feedback = page.getByRole("dialog", { name: "Help us improve zk.money" })
  await expect(feedback).toBeVisible()
  const send = feedback.getByRole("button", { name: "Send feedback" })
  await expect(send).toBeDisabled()
  // Single-choice pair with a visible selected state.
  await feedback.getByRole("radio", { name: "Good" }).click()
  await expect(feedback.getByRole("radio", { name: "Good" })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await feedback.getByRole("radio", { name: "Bad" }).click()
  await expect(feedback.getByRole("radio", { name: "Good" })).toHaveAttribute(
    "aria-checked",
    "false",
  )
  await expect(feedback.getByRole("radio", { name: "Bad" })).toHaveAttribute("aria-checked", "true")
  await expect(send).toBeEnabled()
  await feedback.getByLabel("Anything else you'd like to share?").fill("More cats please")
  await send.click()
  await expect(feedback).not.toBeVisible()
  await expect(page.getByText("Feedback sent — thank you!")).toBeVisible()
  const fb = reports.find((r) => r.context === "feedback")!
  expect(fb.message).toBe("More cats please")
  expect(fb.detail).toBe("rating: bad")

  // ── Logout confirms before ending the session ──
  await page.getByRole("button", { name: "Close" }).click()
  await page.getByRole("button", { name: "Log out" }).click()
  const confirm = page.getByRole("dialog", { name: "Log out?" })
  await expect(confirm).toBeVisible()
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).not.toBeVisible()
  await expect(page.getByText("Total private balance")).toBeVisible()
  await page.getByRole("button", { name: "Log out" }).click()
  await confirm.getByRole("button", { name: "Log out" }).click()
  await expect(page).toHaveURL(/\/claim/)
})
