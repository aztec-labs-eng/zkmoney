import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, writeFile, readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import path from "node:path"
import { startCaptureServer, walletDir } from "../server.mjs"
import { cameraStep, installCameraFixture } from "../camera.mjs"
import { installCaptureGuard, loadChromium, verificationErrors } from "../capture-support.mjs"
import { FIXTURE_TIME, settle } from "../plan.mjs"

const repo = path.resolve(walletDir, "../..")
const insets = { top: 47, right: 6, bottom: 34, left: 6 }
const phones = [
  { width: 390, height: 844 },
  { width: 402, height: 879 },
  { width: 390, height: 667 },
]
const scanner = (page) => page.getByRole("dialog", { name: "Scan QR code", exact: true })
const button = (page, name) => page.getByRole("button", { name, exact: true })
const connect = (page) => page.getByRole("dialog", { name: "Add contact", exact: true })
async function live(page) {
  await page.getByText("Point your camera at a wallet QR code.", { exact: true }).waitFor()
}
async function openContacts(page) {
  await page.getByRole("navigation").getByRole("button", { name: "Send", exact: true }).click()
  await button(page, "See all").click()
  await page.waitForURL("**/contacts")
  await page.locator(".ww-contacts").waitFor()
}
async function openScan(page) {
  await button(page, "Scan QR code").click()
  await live(page)
}
async function receive(page) {
  await page.waitForURL("**/receive")
  await page.getByLabel("Your pay code", { exact: true }).waitFor()
}
async function focusWithin(page, modal) {
  assert(
    await modal.evaluate((node) => node.contains(document.activeElement)),
    "focus belongs to the visible native dialog",
  )
  await page.keyboard.press("Tab")
  assert(
    await modal.evaluate((node) => node.contains(document.activeElement)),
    "Tab stays in the visible native dialog",
  )
}

async function visibleFocus(page) {
  const focused = await page.evaluate(() => {
    const node = document.activeElement
    const box = node?.getBoundingClientRect()
    const style = node ? getComputedStyle(node) : null
    return {
      tag: node?.tagName,
      className: node?.className,
      viable:
        !!node &&
        node !== document.body &&
        node.isConnected &&
        !node.closest("[inert]") &&
        box.width > 0 &&
        box.height > 0 &&
        box.right > 0 &&
        box.left < innerWidth &&
        box.bottom > 0 &&
        box.top < innerHeight &&
        style.visibility !== "hidden" &&
        style.display !== "none",
    }
  })
  assert(focused.viable, "closing or invalidating the overlay leaves viable visible focus")
  return focused
}

async function connectGeometry(page) {
  await page.evaluate(() => document.fonts.ready)
  const geometry = await page.locator(".ww-connect__identity").evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const style = getComputedStyle(node)
    return {
      text: node.textContent,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      box: node.getBoundingClientRect().toJSON(),
      lines: [...range.getClientRects()].map((rect) => rect.toJSON()),
      style: {
        overflowWrap: style.overflowWrap,
        overflow: style.overflow,
        whiteSpace: style.whiteSpace,
        textOverflow: style.textOverflow,
      },
    }
  })
  assert.equal(geometry.text, "@" + "a".repeat(31), "the complete recipient identity is rendered")
  assert(geometry.scrollWidth <= geometry.clientWidth, "long identity does not widen the document")
  assert(geometry.lines.length > 0)
  for (const line of geometry.lines) {
    assert(
      line.left >= geometry.box.left - 0.1 && line.right <= geometry.box.right + 0.1,
      "each identity text line fits its content box",
    )
    assert(
      line.top >= geometry.box.top - 0.1 && line.bottom <= geometry.box.bottom + 0.1,
      "all identity text remains visible",
    )
  }
  assert.equal(geometry.style.overflow, "visible", "identity overflow is not hidden")
  assert.equal(geometry.style.whiteSpace, "normal")
  for (const name of ["Add contact", "Decline"]) {
    const box = await button(connect(page), name).boundingBox()
    assert(
      box.x >= 0 && box.x + box.width <= geometry.clientWidth,
      "existing confirmation controls fit the document",
    )
  }
  return geometry
}

test(
  "actual app scanner transitions, payload routes, guards and dev module worker",
  { timeout: 900_000 },
  async () => {
    const output = await mkdtemp(path.join(tmpdir(), "ult-785-scanner-app-"))
    const report = {
      evidence:
        "actual App, shell, Modal, Receive, classifier and worker; local demo identity/services and controlled media; no device or deployed claims",
      cases: [],
      screenshots: [],
      workerRequests: [],
      sourceHashes: {},
    }
    for (const file of [
      "src/App.tsx",
      "src/ui/shell/AppShell/AppShell.tsx",
      "src/ui/parts/Modal.tsx",
      "src/ui/shell/shell.css",
      "src/ui/parts/PhoneIcon.tsx",
      "src/ui/contacts/ContactsScreen/ContactsScreen.tsx",
      "src/ui/scan/ScannerModal/ScannerModal.tsx",
      "scripts/ui-capture/camera.mjs",
      "scripts/ui-capture/fixtures/scanner.ts",
      "src/ui/contacts/ConnectReceiveScreen/ConnectReceiveScreen.tsx",
      "src/ui/scan/useScanShare.ts",
      "src/ui/scan/ScanNavigation.tsx",
      "src/ui/receive/ReceiveScreen/ReceiveScreen.tsx",
      "src/ui/scan/ScannerModal/ScannerModal.module.css",
      "src/platform/scan/decodeQrImage.ts",
      "vite.config.ts",
    ]) {
      report.sourceHashes[file] = createHash("sha256")
        .update(await readFile(path.join(walletDir, file)))
        .digest("hex")
    }
    const { server, origin } = await startCaptureServer(
      Number(process.env.UI_CAPTURE_TEST_PORT ?? 5785),
      { warm: true },
    )
    const base = new URL(origin)
    let browser
    try {
      browser = await loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH).launch({
        headless: true,
      })
      async function contextFor(
        viewport,
        colorScheme = "dark",
        state = "live",
        launcher = false,
        camera = {},
        query = "demo=activity",
      ) {
        const context = await browser.newContext({
          viewport,
          colorScheme,
          reducedMotion: "reduce",
          serviceWorkers: "block",
        })
        await context.grantPermissions(["local-network-access"], { origin })
        await installCaptureGuard(context, base, report)
        await installCameraFixture(context, { ...camera, state })
        await context.addInitScript(
          ({ edges, launcher }) => {
            if (launcher) window.__ZKMONEY_DESKTOP_BRIDGE__ = { l1SubmitPath: "/launcher-test" }
            document.addEventListener("DOMContentLoaded", () => {
              for (const [edge, value] of Object.entries(edges))
                document.documentElement.style.setProperty(
                  `--ww-safe-area-${edge}`,
                  `${value}px`,
                  "important",
                )
            })
          },
          { edges: insets, launcher },
        )
        context.on("request", (request) => {
          if (request.url().includes("qrDecoder.worker") || request.url().includes("jsqr"))
            report.workerRequests.push(request.url())
        })
        const page = await context.newPage()
        await page.clock.setFixedTime(new Date(FIXTURE_TIME))
        await page.goto(`${origin}/?${query}`, { waitUntil: "domcontentloaded", timeout: 60_000 })
        await page.locator(".ww-shell").waitFor({ timeout: 60_000 })
        page.setDefaultTimeout(15_000)
        await settle(page)
        return { context, page }
      }
      async function shot(page, name) {
        await settle(page)
        await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" })
        report.screenshots.push(`${name}.png`)
      }
      for (const viewport of phones)
        for (const colorScheme of ["dark", "light"]) {
          const { context, page } = await contextFor(viewport, colorScheme)
          const name = `${viewport.width}x${viewport.height}-${colorScheme}`
          try {
            await openContacts(page)
            const start = await page.evaluate(() => ({
              url: location.href,
              length: history.length,
            }))
            const scan = page.locator(".ww-contacts__search > .ww-contacts__search-action")
            await openScan(page)
            const box = await scanner(page).locator(".ww-modal").boundingBox()
            assert(Math.abs(box.height - viewport.height) < 1, "scanner occupies the full viewport")
            await focusWithin(page, scanner(page))
            await shot(page, `${name}-scan`)
            await page.keyboard.press("Escape")
            await scanner(page).waitFor({ state: "detached" })
            assert(
              await scan.evaluate((node) => node === document.activeElement),
              "Contacts-origin close restores invoking Scan",
            )
            assert.deepEqual(
              await page.evaluate(() => ({ url: location.href, length: history.length })),
              start,
              "opening and closing Scan does not navigate or grow history",
            )
            // Actual dev worker decodes a camera frame, stops tracks, and seeds existing search once.
            await page.keyboard.press("Enter")
            await live(page)
            await cameraStep(page, { operation: "payload", value: "@newfriend.zk.money" })
            const input = page.getByRole("searchbox", { name: "Search @tag", exact: true })
            await input.waitFor()
            await page.waitForFunction(
              () => document.querySelector('[aria-label="Search @tag"]')?.value === "newfriend",
            )
            assert(
              await input.evaluate((node) => node === document.activeElement),
              "destination search retains focus",
            )
            assert.equal(
              await page.evaluate(() => history.state?.usr?.searchTag),
              undefined,
              "one-shot seed consumed",
            )
            await cameraStep(page, { operation: "assertStopped" })
            assert.equal(await scanner(page).count(), 0)
            await input.fill("editedfriend")
            await page.waitForTimeout(650)
            assert.equal(
              await input.inputValue(),
              "editedfriend",
              "resolution rerenders preserve edits",
            )
            assert.equal(await scan.count(), 1)
            assert.equal(await page.locator(".ww-contacts__head-actions").count(), 0)
            assert.equal(
              await button(page, "Share @tag").count(),
              0,
              "Contacts has no duplicate Share entry",
            )
            assert.equal(
              await page.getByRole("searchbox", { name: "Search @tag", exact: true }).count(),
              1,
            )
            const geometry = await scan.evaluate((node) => {
              const search = node.previousElementSibling
              return {
                scan: node.getBoundingClientRect().toJSON(),
                search: search.getBoundingClientRect().toJSON(),
                glyph: node.firstElementChild.getBoundingClientRect().toJSON(),
                grid: getComputedStyle(node.parentElement).gridTemplateColumns,
                documentWidth: document.documentElement.scrollWidth,
                viewportWidth: innerWidth,
              }
            })
            assert.equal(geometry.scan.width, 44)
            assert.equal(geometry.scan.height, 44)
            assert(Math.abs(geometry.glyph.width - 20.16) < 0.02)
            assert(
              Math.abs(geometry.scan.top - geometry.search.top) < 0.1,
              "Scan stays aligned with the top of search",
            )
            assert(
              Math.abs(geometry.scan.left - geometry.search.right - 8) < 0.1,
              "Scan follows search with an 8px gap",
            )
            assert(
              geometry.scan.right <= viewport.width - insets.right &&
                geometry.search.left >= insets.left,
            )
            assert(geometry.documentWidth <= geometry.viewportWidth)
            await input.focus()
            await page.keyboard.press("Tab")
            assert(
              await scan.evaluate((node) => node === document.activeElement),
              "Input then Scan keyboard order",
            )
            assert.equal(
              await page
                .getByRole("region", { name: "Contact search results", exact: true })
                .count(),
              0,
              "Scan focus cancels the lookup panel",
            )
            await shot(page, `${name}-contacts`)
            const contactsHistory = await page.evaluate(() => ({
              url: location.href,
              length: history.length,
            }))
            await cameraStep(page, { operation: "payload", value: "" })
            await page.keyboard.press("Enter")
            await live(page)
            await page.keyboard.press("Escape")
            assert(
              await scan.evaluate((node) => node === document.activeElement),
              "Contacts-origin exit restores invoking Scan",
            )
            assert.equal(
              await input.inputValue(),
              "editedfriend",
              "closing Scan preserves search edits",
            )
            assert.deepEqual(
              await page.evaluate(() => ({ url: location.href, length: history.length })),
              contactsHistory,
            )
            await page.keyboard.press("Enter")
            await live(page)
            const video = await page.locator("video").elementHandle()
            await button(page, "Show my QR code").click()
            await cameraStep(page, { operation: "assertStopped" })
            assert.equal(await video.evaluate((node) => node.srcObject), null)
            await receive(page)
            assert.equal(await scanner(page).count(), 0)
            assert.equal(
              await page.evaluate(() => history.length),
              contactsHistory.length + 1,
              "Show my QR code is one navigation",
            )
            await shot(page, `${name}-receive`)
            report.cases.push({
              name,
              passed: true,
              stats: await cameraStep(page, { operation: "assertStopped" }),
              fullViewport: box,
            })
          } catch (error) {
            await shot(page, `${name}-failure`).catch(() => {})
            throw error
          } finally {
            await context.close()
          }
        }
      for (const widths of [
        [402, 641],
        [402, 641, 402],
      ]) {
        const { context, page } = await contextFor({ width: widths[0], height: 879 })
        try {
          await openContacts(page)
          const start = await page.evaluate(() => ({ url: location.href, length: history.length }))
          await openScan(page)
          for (const width of widths.slice(1)) {
            await page.setViewportSize({ width, height: 879 })
            await scanner(page).waitFor({ state: "detached" })
            await settle(page)
            assert.equal(
              await scanner(page).count(),
              0,
              "a scanner opening that lapsed does not show again",
            )
            await visibleFocus(page)
          }
          await cameraStep(page, { operation: "assertStopped" })
          const focus = await visibleFocus(page)
          assert.deepEqual(
            await page.evaluate(() => ({ url: location.href, length: history.length })),
            start,
          )
          assert.equal(await page.evaluate(() => document.body.style.overflow), "")
          const name = "scan-resize-" + widths.join("-")
          await shot(page, name)
          report.cases.push({ name, passed: true, focus })
        } finally {
          await context.close()
        }
      }
      {
        const { context, page } = await contextFor(phones[2], "dark", "live", false, {
          torch: true,
        })
        try {
          await openContacts(page)
          await openScan(page)
          await button(page, "Turn flashlight on").click()
          assert.equal(
            await button(page, "Turn flashlight off").getAttribute("aria-pressed"),
            "true",
          )
          assert.equal(
            await page.evaluate(() => window.__walletCaptureCamera.stats().activeTorchTracks),
            1,
          )
          await shot(page, "torch-on")
          await button(page, "Turn flashlight off").click()
          assert.deepEqual(
            await page.evaluate(() => window.__walletCaptureCamera.stats().torchChanges),
            [true, false],
          )
          await button(page, "Turn flashlight on").click()
          await button(page, "Show my QR code").click()
          assert.equal(
            (await cameraStep(page, { operation: "assertStopped" })).activeTorchTracks,
            0,
          )
          await receive(page)
          report.cases.push({ name: "torch-and-show-my-code", passed: true })
        } finally {
          await context.close()
        }
      }
      for (const state of ["pending", "denied", "unavailable"]) {
        const { context, page } = await contextFor(phones[2], "dark", state)
        try {
          await openContacts(page)
          await button(page, "Scan QR code").click()
          await scanner(page).waitFor()
          if (state !== "pending") await page.getByRole("alert").waitFor()
          await shot(page, `app-${state}`)
          await page
            .getByLabel("Paste a link or @tag", { exact: true })
            .fill("0x" + "12".repeat(20))
          await button(page, "Continue").click()
          await page.getByRole("alert").filter({ hasText: "not a saved contact" }).waitFor()
          assert.equal(
            await page
              .getByLabel("Paste a link or @tag", { exact: true })
              .getAttribute("aria-invalid"),
            "true",
          )
          await page
            .getByLabel("Paste a link or @tag", { exact: true })
            .fill("https://wallet.test/connect#bad!")
          await button(page, "Continue").click()
          await page.getByRole("alert").filter({ hasText: "connect link is invalid" }).waitFor()
          await page.getByLabel("Paste a link or @tag", { exact: true }).fill("@ada")
          await button(page, "Continue").click()
          await page.waitForURL("**/contacts/ada")
          if (state === "pending") await cameraStep(page, { operation: "grant" })
          await page.waitForFunction(() => window.__walletCaptureCamera.stats().activeTracks === 0)
          assert(
            await page
              .locator(".ww-main")
              .evaluate((node) => node.contains(document.activeElement)),
            "existing contact receives focus",
          )
          report.cases.push({
            name: `manual-${state}`,
            passed: true,
            stats: await cameraStep(page, { operation: "assertStopped" }),
          })
        } finally {
          await context.close()
        }
      }
      for (const [kind, viewport, colorScheme] of [
        ...phones.flatMap((viewport) =>
          ["dark", "light"].map((preference) => ["connect", viewport, preference]),
        ),
        ["paylink", phones[0], "dark"],
        ["preparedPaylink", phones[0], "dark"],
        ["request", phones[0], "dark"],
      ]) {
        // The seed primes the fixture's token only for a fixture active at boot.
        const { context, page } = await contextFor(
          viewport,
          colorScheme,
          "live",
          false,
          {},
          "demo=activity&flowFixture=success",
        )
        try {
          const inputs = await page.evaluate(async () => {
            const fixture = await import("/scripts/ui-capture/fixtures/scanner.ts")
            return {
              corpus: await fixture.scannerCorpus(),
              contacts: await fixture.scannerContacts(),
            }
          })
          const payload = inputs.corpus[kind]
          const isPaylink = kind === "paylink" || kind === "preparedPaylink"
          if (kind === "connect")
            assert(payload.length > 300, "long connect packet uses the production mint")
          await openContacts(page)
          await openScan(page)
          const before = await page.evaluate(() => {
            window.__scannerNavigations = []
            const push = history.pushState.bind(history)
            history.pushState = (state, unused, url) => {
              window.__scannerNavigations.push(String(url))
              return push(state, unused, url)
            }
            return history.length
          })
          await cameraStep(page, { operation: "payload", value: payload })
          await page.waitForFunction(() => window.__scannerNavigations.length > 0)
          const target = "/" + (isPaylink ? "link" : kind) + "#" + payload.split("#")[1]
          assert.deepEqual(
            await page.evaluate(() => window.__scannerNavigations),
            [target],
            "one handoff preserves the full packet",
          )
          if (isPaylink) {
            // The existing signed-in claim route consumes the fragment and replaces itself with Home.
            await page.getByRole("dialog", { name: "Claim your payment", exact: true }).waitFor()
            await button(page, "Accept").waitFor()
            if (kind === "preparedPaylink") {
              const claim = page.getByRole("dialog", { name: "Claim your payment", exact: true })
              assert.equal(
                await claim.getByText("Tx hash", { exact: true }).count(),
                0,
                "prepared link has no funding transaction row",
              )
              assert.equal(
                await claim.getByRole("link").count(),
                0,
                "prepared link has no funding transaction link",
              )
            }
          } else if (kind === "request") {
            // A signed-in payer's request opens its payee's send screen on the request's Pay sheet.
            await page.waitForURL((url) => url.pathname === "/contacts/ada/send")
            await page
              .getByRole("dialog", { name: "Pay", exact: true })
              .getByRole("button", { name: "Pay $24.00", exact: true })
              .waitFor()
          } else await page.waitForURL((url) => url.pathname === "/" + kind)
          await scanner(page).waitFor({ state: "detached" })
          if (kind === "connect") await button(connect(page), "Add contact").waitFor()
          else await page.locator(".ww-modal, .ww-panel, .ww-flow").first().waitFor()
          await settle(page)
          await cameraStep(page, { operation: "assertStopped" })
          const contacts = await page.evaluate(async () =>
            (await import("/scripts/ui-capture/fixtures/scanner.ts")).scannerContacts(),
          )
          assert.deepEqual(
            contacts,
            inputs.contacts,
            "scan opens the existing confirmation without adding a contact",
          )
          assert.equal(
            await page.evaluate(() => history.length),
            before + 1,
            "one destination handoff",
          )
          assert(
            await page
              .locator(".zkm-root")
              .evaluate(
                (node) =>
                  node.contains(document.activeElement) &&
                  !document.activeElement.closest(".ww-shell-header, .ww-sidebar"),
              ),
            "destination owns focus even when SidebarLayout unmounts",
          )
          if (kind === "request") {
            const pay = page.getByRole("dialog", { name: "Pay", exact: true })
            assert.equal(
              await pay.getByRole("button", { name: "Pay $24.00", exact: true }).count(),
              1,
              "request keeps its amount after the handoff",
            )
            assert.match(
              await pay.innerText(),
              /Dinner and groceries for the weekend, including the train tickets home\./,
              "request keeps its note after the handoff",
            )
          }
          const geometry = kind === "connect" ? await connectGeometry(page) : undefined
          if (geometry) {
            assert(geometry.lines.length > 1, "the long phone identity wraps across visible lines")
            assert.equal(geometry.style.overflowWrap, "anywhere")
          }
          const name =
            kind === "connect"
              ? `payload-connect-${viewport.width}x${viewport.height}-${colorScheme}`
              : kind === "preparedPaylink"
              ? "payload-prepared-paylink"
              : `payload-${kind}`
          await shot(page, name)
          report.cases.push({ name, payload, viewport, geometry, passed: true })
        } finally {
          await context.close()
        }
      }
      // Desktop has no scanner entry; since #1629 its connect sheet wraps a long identity as phones do.
      {
        const { context, page } = await contextFor({ width: 1280, height: 832 })
        try {
          const payload = await page.evaluate(
            async () =>
              (
                await (await import("/scripts/ui-capture/fixtures/scanner.ts")).scannerCorpus()
              ).connect,
          )
          await page.goto(`${origin}/connect?demo=activity#${payload.split("#")[1]}`)
          await button(connect(page), "Add contact").waitFor()
          await settle(page)
          const geometry = await connectGeometry(page)
          assert(geometry.lines.length > 1, "the long desktop identity wraps across visible lines")
          assert.equal(geometry.style.overflowWrap, "anywhere")
          await shot(page, "payload-connect-desktop")
          report.cases.push({ name: "payload-connect-desktop", passed: true, geometry })
        } finally {
          await context.close()
        }
      }
      for (const state of ["nameless", "pending"]) {
        // A registering wallet's activation card reads the slot grid, which only a fixture answers.
        const { context, page } = await contextFor(
          phones[0],
          "dark",
          "live",
          false,
          {},
          "demo=activity&flowFixture=success",
        )
        try {
          await openContacts(page)
          await button(page, "Scan QR code").waitFor()
          await page.evaluate(
            async (state) =>
              (await import("/scripts/ui-capture/fixtures/scanner.ts")).seedScannerGuard(state),
            state,
          )
          await button(page, "Scan QR code").waitFor({ state: "detached" })
          assert.equal(
            await button(page, "Share @tag").count(),
            0,
            "guarded Contacts does not retain the removed Share button",
          )
          await shot(page, "guard-" + state + "-contacts")
          assert.equal((await cameraStep(page, { operation: "assertStopped" })).requests, 0)
          report.cases.push({ name: "guard-" + state + "-contacts", passed: true })
        } finally {
          await context.close()
        }
      }
      for (const [width, launcher] of [
        [640, false],
        [641, false],
        [1280, false],
        [390, true],
      ]) {
        const { context, page } = await contextFor(
          { width, height: 832 },
          "light",
          "live",
          launcher,
        )
        try {
          await openContacts(page)
          assert.equal(
            await button(page, "Scan QR code").count(),
            width <= 640 && !launcher ? 1 : 0,
          )
          await shot(page, `guard-${width}-${launcher ? "launcher" : "browser"}`)
          assert.equal((await cameraStep(page, { operation: "assertStopped" })).requests, 0)
          report.cases.push({ name: `guard-${width}-${launcher}`, passed: true })
        } finally {
          await context.close()
        }
      }
      assert(
        report.workerRequests.some((url) => url.includes("qrDecoder.worker")),
        "actual App requested the dev worker",
      )
      assert(
        report.workerRequests.every((url) => new URL(url).origin === origin),
        "worker dependencies stay same-origin",
      )
      assert.deepEqual(verificationErrors(report), [])
    } catch (error) {
      report.error = error.stack ?? String(error)
      throw error
    } finally {
      await browser?.close()
      await server.close()
      await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2))
      console.info(`Integrated scanner evidence: ${output}`)
    }
  },
)
