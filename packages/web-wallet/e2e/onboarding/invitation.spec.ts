import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { continueSignIn } from "../support/browser"
import { forwardBrowserProblems } from "../support/console"
import { expectRegistrationSheet, FIRST_LOAD_MS } from "../support/onboarding"

test.beforeEach(({ page }) => forwardBrowserProblems(page))

test("the landing offers one way in, and a claim link's field gates on a valid handle", async ({
  page,
}) => {
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Money that moves privately" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await expect(page.getByRole("textbox", { name: "Your tag" })).toHaveCount(0)
  await expect(page.getByTestId("create-wallet")).toBeEnabled()

  await page.goto("/claim/honktheg00se")
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  const input = page.getByRole("textbox", { name: "Your tag" })
  const unlock = page.getByTestId("unlock-access")

  await input.fill("not a handle!")
  await expect(unlock).toBeDisabled()
  await expect(page.getByText("Letters, numbers and hyphens only")).toHaveCount(0)
  await input.press("Enter")
  await expect(page.getByText("Letters, numbers and hyphens only")).toBeVisible()

  await input.fill("honktheg00se")
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await expect(unlock).toBeEnabled()
  await expect(page.getByText("Start interacting with zk.money")).toBeVisible()
})

test("Log in opens the passkey prompt on /enter; cancelling returns to /claim", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.credentials, "get", { value: () => new Promise(() => {}) })
  })
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Money that moves privately" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("have-wallet").click()
  await expect(page).toHaveURL(/\/enter$/)
  await continueSignIn(page, 120_000)
  await expect(page.getByTestId("enter-passkey")).toBeVisible({ timeout: 120_000 })
  await page.getByRole("button", { name: "Cancel sign-in" }).click()
  await expect(page).toHaveURL(/\/claim$/)
})

test("the sign-in card's Endpoints link opens the editor over the card and hands it back", async ({
  page,
}) => {
  await page.goto("/enter")
  const card = page.getByTestId("sign-in-start")
  await expect(card).toBeVisible({ timeout: 120_000 })
  await card.evaluate((form) => {
    const w = window as unknown as { signInSubmits: number }
    w.signInSubmits = 0
    form.addEventListener("submit", () => w.signInSubmits++)
  })
  const submits = () =>
    page.evaluate(() => (window as unknown as { signInSubmits: number }).signInSubmits)
  const tag = card.getByRole("textbox", { name: "Your tag" })
  await tag.fill("someone")
  await card.getByTestId("sign-in-login").click()
  await expect(card.getByTestId("by-tag-notFound")).toBeVisible()
  const link = page.getByTestId("sign-in-endpoints")
  const editor = page.getByRole("dialog", { name: "Endpoints" })

  await link.click()
  await expect(editor).toBeVisible()
  const nodeField = editor.getByLabel("Aztec node URL")
  await nodeField.fill("http://127.0.0.1:8080")
  expect(await nodeField.evaluate((input: HTMLInputElement) => input.form)).toBeNull()
  await nodeField.press("Enter")
  expect(await submits()).toBe(0)
  await expect(page).toHaveURL(/\/enter$/)

  const focusInCard = () =>
    card.evaluate((form) => !!form.closest(".ww-modal")?.contains(document.activeElement))

  await editor.getByRole("button", { name: "Cancel" }).click()
  await expect(editor).toBeHidden()
  expect(await focusInCard()).toBe(true)
  await expect(tag).toHaveValue("someone")

  await link.click()
  await expect(editor).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(editor).toBeHidden()
  await expect(card).toBeVisible()
  expect(await focusInCard()).toBe(true)
  await expect(tag).toHaveValue("someone")
  expect(await submits()).toBe(0)
})

test("the invitation pill saves a node, and the wallet boots on it after the reload", async ({
  page,
}) => {
  await page.goto("/claim")
  const heading = page.getByRole("heading", { name: "Money that moves privately" })
  await expect(heading).toBeVisible({ timeout: FIRST_LOAD_MS })
  const pill = page.getByTestId("invite-endpoints")
  await expect(pill).toHaveText("ENDPOINTS")
  await pill.click()
  const editor = page.getByRole("dialog", { name: "Endpoints" })
  const nodeField = editor.getByLabel("Aztec node URL")

  const [host, port] = (await nodeField.getAttribute("placeholder"))!
    .replace(/^Default: /, "")
    .split(":")
  const aliasHost = host!.endsWith(".e2e.invalid")
    ? "node-alias.e2e.invalid"
    : `${host === "localhost" ? "127.0.0.1" : "localhost"}:${port}`
  let aliasRequests = 0
  page.on("request", (request) => {
    if (new URL(request.url()).host === aliasHost) aliasRequests++
  })
  await nodeField.fill(`http://${aliasHost}`)
  await editor.getByRole("button", { name: "Save & reload" }).click()

  await expect(pill).toHaveText("CUSTOM NODE", { timeout: 120_000 })
  await expect(heading).toBeVisible()
  expect(aliasRequests).toBeGreaterThan(0)
  const stores = await page.evaluate(async () => {
    const root = (await navigator.storage.getDirectory()) as unknown as {
      keys(): AsyncIterable<string>
    }
    const names: string[] = []
    for await (const name of root.keys()) if (name.startsWith(".aztec-kv-pxe-")) names.push(name)
    return names
  })
  expect(stores.some((name) => name.includes("_"))).toBe(true)
  expect(stores.some((name) => !name.includes("_"))).toBe(true)
})

test("a browser without passkey support is detected and explained", async ({ page }) => {
  await page.addInitScript(() => {
    // @ts-expect-error deliberate capability removal
    delete window.PublicKeyCredential
  })
  const handle = suiteHandle("np")
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await expect(page.getByText(/This browser doesn't support passkeys/)).toBeVisible()
  await expect(page.getByRole("button", { name: /^Deposit/ })).toBeDisabled()
})
