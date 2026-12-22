import { devices, expect, test } from "../support/test"
import { forwardBrowserProblems } from "../support/browser"
import { FIRST_LOAD_MS } from "../support/onboarding"

const { defaultBrowserType: _phoneBrowser, ...phoneDevice } = devices["iPhone 15"]

test.use(phoneDevice)

test("an iPhone with no platform authenticator gets the card on Home's signup, with a retry and a way back", async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    const w = window as unknown as { creates: number }
    w.creates = 0
    Object.defineProperty(PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable", {
      value: () => Promise.resolve(false),
    })
    Object.defineProperty(navigator.credentials, "create", {
      value: () => {
        w.creates += 1
        return Promise.reject(new DOMException("Not allowed", "NotAllowedError"))
      },
    })
  })
  forwardBrowserProblems(page)
  const creates = () => page.evaluate(() => (window as unknown as { creates: number }).creates)

  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Money that moves privately" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("create-wallet").click()
  await page.getByTestId("activation-create-passkey").click()

  const card = page.getByTestId("create-refused")
  await expect(card).toBeVisible({ timeout: 60_000 })
  await expect(card).toHaveAttribute("data-reason", "NoPlatformAuthenticator")
  await expect(page.getByTestId("create-start-over")).toHaveCount(0)
  await expect(page.locator(".ww-deposit-actions")).toHaveCount(0)

  const before = await creates()
  await card.getByTestId("create-retry").click()
  await expect.poll(creates).toBe(before + 1)
  await expect(card).toHaveAttribute("data-reason", "NoPlatformAuthenticator")

  await card.getByTestId("create-back").click()
  await expect(card).toHaveCount(0)
  await expect(page.getByTestId("activation-create-passkey")).toBeVisible()
})
