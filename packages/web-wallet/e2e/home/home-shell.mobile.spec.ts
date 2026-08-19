import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "../helpers"

// The mobile shell: single column, NO right rail (a deliberate removal), account top bar with the
// state-dependent action icon, drawer nav, Share @tag with "Scan instead", and the scanner's
// camera states. Runs on the "mobile" Playwright project (Pixel 7 + fake camera flags).
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

const NAV_LABELS = [
  "Home",
  "Contacts",
  "Deposit",
  "Send",
  "Receive",
  "Withdraw",
  "Activity",
  "Settings",
  "Log out",
]

test("mobile shell: single column, drawer, share @tag, scanner states", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `hmm${Date.now().toString(36)}`
  forwardBrowserProblems(page)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["camera", "clipboard-read", "clipboard-write"])

  await onboard(page, handle, FLOW_TIMEOUT)

  // ── Single column: the wallet card renders; the left nav and the right rail do not — the rail
  // is removed on mobile, not stacked.
  await expect(page.getByTestId("wallet-card")).toBeVisible()
  await expect(page.getByTestId("left-nav")).toBeHidden()
  await expect(page.getByTestId("right-rail")).toBeHidden()
  await expect(page.getByTestId("rail-paylink-promo")).toBeHidden()

  // ── Top bar: account block left; menu + the empty-state action icon (tag QR) right.
  const account = page.getByTestId("topbar-account-mobile")
  await expect(account.getByText(`@${handle}`)).toBeVisible()
  await expect(account.getByText(".zk.money")).toBeVisible()
  await expect(page.getByTestId("topbar-menu")).toBeVisible()
  await expect(page.getByTestId("topbar-qr-mobile")).toBeVisible()

  // ── Drawer: logo, QR button, close X, then the same nav items in the same order.
  await page.getByTestId("topbar-menu").click()
  const drawer = page.getByTestId("nav-drawer")
  await expect(drawer).toBeVisible()
  await expect(drawer.getByText("zk.money", { exact: true })).toBeVisible()
  await expect(drawer.getByTestId("drawer-qr")).toBeVisible()
  await expect(drawer.locator(".wws-nav-item")).toHaveText(NAV_LABELS)
  await drawer.getByRole("button", { name: "Close menu" }).click()
  await expect(drawer).toHaveCount(0)

  // ── Drawer QR button opens Share @tag; the mobile modal adds "Scan instead".
  await page.getByTestId("topbar-menu").click()
  await page.getByTestId("drawer-qr").click()
  const modal = page.getByTestId("share-tag-modal")
  await expect(modal.getByText("Share @tag")).toBeVisible()
  await expect(modal.getByText("Let your friend find you directly.")).toBeVisible()
  await expect(modal.getByText("Searching someone?")).toBeVisible()

  // ── Scan instead → scanner (fake camera active); Show my QR code returns to the modal.
  await modal.getByRole("button", { name: "Scan instead" }).click()
  const scanner = page.getByTestId("scan-screen")
  await expect(scanner).toBeVisible()
  await expect(page.getByTestId("share-tag-modal")).toHaveCount(0)
  await expect(scanner.getByText("Share @tag?")).toBeVisible()
  // Headless Linux Chromium ships no BarcodeDetector — the unsupported fallback must render
  // rather than a silent dead viewfinder. (Decode success/failure is unit-tested in payTag.)
  await expect(
    scanner.getByText("This browser can't scan QR codes — show your QR code instead."),
  ).toBeVisible({ timeout: 20_000 })
  await scanner.getByRole("button", { name: "Show my QR code" }).click()
  await expect(page.getByTestId("share-tag-modal")).toBeVisible()
  await expect(page.getByTestId("scan-screen")).toHaveCount(0)

  // ── Camera permission denied → explicit blocked state.
  await modal.getByRole("button", { name: "Scan instead" }).click()
  await expect(page.getByTestId("scan-screen")).toBeVisible()
  await page.getByRole("button", { name: "Close scanner" }).click()
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"))
  })
  await page.getByTestId("topbar-menu").click()
  await page.getByTestId("drawer-qr").click()
  await page.getByRole("button", { name: "Scan instead" }).click()
  await expect(page.getByText("Camera access is blocked", { exact: false })).toBeVisible()

  // ── No camera at all → its own state.
  await page.getByRole("button", { name: "Close scanner" }).click()
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("missing", "NotFoundError"))
  })
  await page.getByTestId("topbar-qr-mobile").click()
  await page.getByRole("button", { name: "Scan instead" }).click()
  await expect(page.getByText("No camera available on this device.")).toBeVisible()
  await page.getByRole("button", { name: "Close scanner" }).click()
})
