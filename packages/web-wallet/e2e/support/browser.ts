import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type CDPSession,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test"
import { forwardRoute } from "./worldRoute"

export { collectPageErrors, forwardBrowserProblems } from "./console"

/**
 * Per-test budget. Nothing is expected to use this — it is the ceiling that turns a hang into a
 * report while the run is still worth reading. CI's worst spec is a few minutes; a local run with
 * in-browser proving on is several times that, hence the headroom.
 */
export const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 600_000)

/** The whole page as one whitespace-collapsed string — for text no locator can name. */
export const bodyText = async (page: Page) =>
  (await page.locator("body").innerText()).replace(/\s+/g, " ")

/**
 * Picks `choice` on the creation sheet's dropdown where it is offered and not already picked. A
 * sheet with one option has no dropdown, and keeps that option.
 */
export async function chooseSignUpOption(page: Page, choice: string): Promise<void> {
  const sheet = page.getByTestId("phone-steps")
  if ((await sheet.getAttribute("data-choice")) === choice) return
  const trigger = page.getByTestId("phone-steps-choice")
  if (!(await trigger.isVisible())) return
  await trigger.click()
  await expect(page.getByRole("listbox")).toBeVisible()
  const option = page.getByTestId(`phone-steps-option-${choice}`)
  if (await option.isVisible()) await option.click()
  else await page.keyboard.press("Escape")
}

/**
 * A laptop holds every passkey ceremony at the creation sheet until the user presses on; the
 * suite's default posture is a laptop, so every ceremony trigger is followed by this. The sheet
 * opens on this computer's own managers where the browser's claims allow it (a Mac at the floor
 * running the suite locally), so the phone is picked first: every flow here creates over the
 * roaming authenticator with a cross-device request, whatever machine runs it.
 */
export async function continuePastPhoneSteps(page: Page, timeout = 60_000): Promise<void> {
  const proceed = page.getByTestId("phone-steps-continue")
  await expect(proceed).toBeVisible({ timeout })
  await chooseSignUpOption(page, "phone")
  await proceed.click({ timeout })
}

/**
 * The last create request the e2e build's wallet issued (`useAuthenticator.ts` records it): the
 * device asked for, the hints, and the timeout, each absent when the request carried none.
 */
export async function lastCreateRequest(
  page: Page,
): Promise<{ authenticatorAttachment?: string; hints?: string[]; timeoutMs?: number } | null> {
  const raw = await readWalletKey(page, "webwallet.e2e.lastCreateRequest")
  return raw
    ? (JSON.parse(raw) as {
        authenticatorAttachment?: string
        hints?: string[]
        timeoutMs?: number
      })
    : null
}

/**
 * A sign-in lands on the tag screen, whose "Show passkeys" opens the browser's own prompt, and an
 * unlock on "Unlock with passkey"; either way the prompt then offers whatever holds the passkey,
 * which the suite's virtual authenticator answers. This presses on from whichever the page shows.
 * The screen's other ways in — a remembered account's row, a typed tag's Login — are pressed by the
 * specs that cover them.
 */
export const signInPrompt = (page: Page): Locator =>
  page
    .getByTestId("sign-in-show-passkeys")
    .or(page.getByRole("button", { name: "Unlock with passkey" }))

export async function continueSignIn(page: Page, timeout = 60_000): Promise<void> {
  await signInPrompt(page).first().click({ timeout })
}

/**
 * Where a sign-in on a browser with no record of the passkey lands when its L1 account names the
 * passkey's key. The "approve again" sheet instead means the key was not read from L1 and the
 * passkey is being asked again — reported as that, not sat out.
 */
export async function afterOnePrompt(page: Page, landed: Locator, timeout: number): Promise<void> {
  const again = page.getByTestId("approve-again")
  await expect(landed.or(again).first()).toBeVisible({ timeout })
  expect(await again.isVisible(), "the sign-in asked for the passkey a second time").toBe(false)
}

/**
 * Where a sign-in lands when nothing names the passkey's key: it holds at the "approve again" sheet
 * and a second assertion recovers the key; landing without that sheet means the key came from
 * somewhere else.
 */
export async function afterApprovingAgain(
  page: Page,
  landed: Locator,
  timeout: number,
): Promise<void> {
  const again = page.getByTestId("approve-again")
  await expect(landed.or(again).first()).toBeVisible({ timeout })
  expect(await again.isVisible(), "the sign-in settled the passkey key with no second prompt").toBe(
    true,
  )
  await page.getByTestId("approve-again-continue").click()
  await expect(landed).toBeVisible({ timeout })
}

/**
 * Every one of `testIds` the page shows from now on, across navigations, collected as each first
 * renders: the proof that a screen never appeared on the way somewhere, which a visibility read once
 * the page has landed cannot give. An element outside the open modal dialog is not shown: the
 * dialog makes it inert, as the onboarding screen's own page is under each of its sheets.
 */
export async function recordShown(page: Page, testIds: readonly string[]): Promise<Set<string>> {
  const shown = new Set<string>()
  await page.exposeBinding("__e2eShown", (_source, testId: string) => void shown.add(testId))
  await page.addInitScript((ids: readonly string[]) => {
    const reported = new Set<string>()
    const check = () => {
      for (const id of ids) {
        if (reported.has(id)) continue
        const element = document.querySelector(`[data-testid="${id}"]`)
        if (!element || element.getClientRects().length === 0) continue
        const modal = document.querySelector("dialog:modal")
        if (modal && !modal.contains(element)) continue
        reported.add(id)
        void window.__e2eShown?.(id)
      }
    }
    new MutationObserver(check).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
    })
  }, testIds)
  return shown
}

type JsonRpcRequest = { id: number | string; method: string; params?: unknown[] }
type JsonRpcResponse = { id: number | string } & Record<string, unknown>

/**
 * Makes every L1 account the page asks `eth_getCode` about look undeployed, so a sign-in finds no
 * installed passkey key and falls back to the second assertion. The wallet batches JSON-RPC, so a
 * batch is forwarded whole and only its `eth_getCode` answers are replaced, matched by id.
 * `deployed` collects each rewritten address that really had code, once its answer is sent.
 * `restore` ends the rewriting and leaves the route in place: removing a page's last route makes
 * Playwright continue the page's requests in flight, which a context route is still answering.
 */
export async function hideL1AccountCode(page: Page, rpcUrl: string) {
  const origin = new URL(rpcUrl).origin
  const deployed: string[] = []
  let hiding = true
  // A glob, not a predicate: a predicate sends every request of the page through this route.
  await page.route(`${origin}/**`, async (route: Route) => {
    if (!hiding) return route.fallback()
    const body = route.request().postDataJSON() as JsonRpcRequest | JsonRpcRequest[] | null
    const requests = body === null ? [] : Array.isArray(body) ? body : [body]
    if (!requests.some((request) => request.method === "eth_getCode")) return route.fallback()
    const response = await forwardRoute(route)
    const answered = (await response.json()) as JsonRpcResponse | JsonRpcResponse[]
    const byId = new Map((Array.isArray(answered) ? answered : [answered]).map((a) => [a.id, a]))
    const hadCode: string[] = []
    const replies = requests.map((request) => {
      const real = byId.get(request.id)
      if (request.method !== "eth_getCode") {
        return (
          real ?? { jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "no reply" } }
        )
      }
      if (typeof real?.result === "string" && real.result !== "0x") {
        hadCode.push(String(request.params?.[0]).toLowerCase())
      }
      return { jsonrpc: "2.0", id: request.id, result: "0x" }
    })
    // The body changes length, so the upstream length and encoding headers no longer describe it.
    const {
      "content-length": _length,
      "content-encoding": _encoding,
      ...headers
    } = response.headers()
    await route.fulfill({
      status: response.status(),
      headers,
      json: Array.isArray(body) ? replies : replies[0],
    })
    deployed.push(...hadCode)
  })
  return {
    deployed,
    restore: () => {
      hiding = false
    },
  }
}

/**
 * After a reload the cached master key normally reopens the wallet with no prompt; a session
 * without a cache (a wiped one, a mismatch) lands on the unlock screen instead. Wait for either the
 * unlock prompt or `settled`, and press on only when the prompt is what appeared.
 */
export async function unlockIfLocked(
  page: Page,
  settled: Locator,
  timeout = 120_000,
): Promise<void> {
  const prompt = signInPrompt(page)
  await expect(prompt.or(settled).first()).toBeVisible({ timeout })
  if (await prompt.first().isVisible()) await continueSignIn(page)
}

/**
 * Which side of the passkey policy a virtual authenticator plays: a phone's stand-in for a laptop,
 * a phone's own, or a laptop's own password manager (`laptop-local`).
 */
export type AuthenticatorPosture = "laptop" | "phone" | "laptop-local"

/** The CDP handle on a virtual authenticator, for reading what it has signed. */
export type VirtualAuthenticator = { cdp: CDPSession; authenticatorId: string }

/**
 * PRF-capable virtual authenticator over CDP (Chromium's `hasPrf` works headless) — passkeys with
 * real key derivation, no prompts. A laptop asks another device for its passkey, so the suite's
 * default is a roaming (`usb`) authenticator, which Chromium reports as `cross-platform` and the
 * policy therefore takes for a security key; a phone, and a laptop creating on its own manager,
 * keep their own, so `internal`. The backup flags follow from that: a roaming key holds the only
 * copy, a synced passkey syncs — `backupEligible` overrides them for the device-bound refusal.
 */
export async function addVirtualAuthenticator(
  context: BrowserContext,
  page: Page,
  posture: AuthenticatorPosture = "laptop",
  { backupEligible = posture !== "laptop" }: { backupEligible?: boolean } = {},
): Promise<VirtualAuthenticator> {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: posture === "laptop" ? "usb" : "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      defaultBackupEligibility: backupEligible,
      defaultBackupState: backupEligible,
      automaticPresenceSimulation: true,
    },
  })
  return { cdp, authenticatorId }
}

/**
 * Turn the page into a Windows laptop whose Chrome answers Client Hints: the row the policy lets
 * create on this computer's own password manager. The wallet reads the claims on each load, so the
 * next navigation is what makes it take.
 */
export async function becomeWindowsLaptop({ cdp }: VirtualAuthenticator): Promise<void> {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
      "Chrome/126.0.0.0 Safari/537.36",
    userAgentMetadata: {
      brands: [
        { brand: "Google Chrome", version: "126" },
        { brand: "Chromium", version: "126" },
      ],
      fullVersion: "126.0.0.0",
      platform: "Windows",
      platformVersion: "15.0.0",
      architecture: "x86",
      model: "",
      mobile: false,
    },
  })
}

/** How many assertions the authenticator has signed so far: its credentials' sign counts, summed. */
export async function assertionCount({
  cdp,
  authenticatorId,
}: VirtualAuthenticator): Promise<number> {
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId })
  return credentials.reduce((total, credential) => total + credential.signCount, 0)
}

/**
 * Leave the wallet for a same-origin page that runs no wallet code, and wait there until the old
 * page's Web Locks are gone: each open store holds one, and they drop only once its OPFS handles do.
 * A wallet page opened before then finds its store still held. Returns the wallet's origin.
 */
export async function releaseWalletStores(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin
  await page.goto("about:blank")
  await page.goto(`${origin}/favicon.png`)
  // Polled from the test: `waitForFunction` ends on a truthy return, and an async predicate's
  // promise is one before the query has answered.
  await expect
    .poll(() => page.evaluate(async () => (await navigator.locks.query()).held?.length), {
      timeout: 30_000,
      intervals: [100, 250],
    })
    .toBe(0)
  return origin
}

/**
 * Wipe this origin's browser data the way a user clearing site data would — every storage backend,
 * not just `localStorage`.
 *
 * The PXE keeps its store in an OPFS-backed sqlite file, and it holds sync access handles for as
 * long as the app is mounted. Clearing `localStorage` out from under a LIVE PXE leaves a torn
 * pair — records gone, database still open and half-written — and the next boot fails with
 * `SQLITE_CORRUPT: database disk image is malformed`, which no amount of Retry recovers because
 * every attempt reopens the same corrupt file. So navigate away first, wait on a same-origin page
 * that runs no wallet code until the old page's Web Locks are gone (each open store holds one, and
 * they drop only once its handles do), then clear the origin over CDP, which reaches OPFS and
 * IndexedDB as well.
 *
 * The analytics question stays answered: the shell asks it on any signed-in screen, and its dialog
 * would block every click of the recovery the wipe sets up.
 */
export async function wipeBrowserData(context: BrowserContext, page: Page): Promise<void> {
  const origin = await releaseWalletStores(page)
  const cdp = await context.newCDPSession(page)
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" })
  await page.addInitScript(() => {
    window.__zkmWalletSeed = {
      ...window.__zkmWalletSeed,
      // An answered consent question: a decline, so nothing is sent.
      "obsidion.obsidion_config:analyticsConsent": "false",
    }
  })
}

/**
 * Wait for `successText`, failing FAST with the modal report if an error surfaces instead. One wait
 * covers both, so none outlives the call: when two pending actions reach a locator handler at the
 * same moment, Playwright resumes only one, and the other waits out its whole timeout.
 */
export async function raceErrorModal(page: Page, successText: string | RegExp, timeout = 300_000) {
  const success = page.getByText(successText)
  const alert = page.getByRole("alertdialog").filter({ visible: true })
  // `first()` picks in page order, so a hidden match must not be in the running.
  await success.filter({ visible: true }).or(alert).first().waitFor({ timeout })
  if ((await alert.count()) > 0) {
    throw new Error(
      `flow surfaced an error instead of "${successText}": ${(await bodyText(page)).slice(0, 400)}`,
    )
  }
  // As strict as a plain wait on the text: more than one match, hidden ones included, fails.
  const matches = await success.count()
  if (matches > 1) throw new Error(`"${successText}" matches ${matches} elements`)
}

/**
 * After a paylink create: the sheet closes onto Paylinks as the passkey ceremony ends, and the link
 * lists there once its deposit lands. Opens the newest row's detail sheet, failing fast on an error.
 */
export async function openCreatedPaylink(page: Page, timeout = 300_000) {
  const row = page
    .getByTestId("paylinks")
    .getByRole("button", { name: "Open payment details" })
    .first()
  const alert = page.getByRole("alertdialog").filter({ visible: true })
  await row.or(alert).first().waitFor({ timeout })
  if ((await alert.count()) > 0) {
    throw new Error(`paylink create surfaced an error: ${(await bodyText(page)).slice(0, 400)}`)
  }
  await row.click()
  await raceErrorModal(page, "Date created", 30_000)
}

/**
 * The e2e build's handle on the active rollup's wallet database (`walletStorage.ts`). Keys carry no
 * rollup prefix; `ready` resolves once the store has opened.
 */
type WalletStorageHook = {
  ready: Promise<void>
  keys(): Promise<string[]>
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
  flush(): Promise<void>
  seedOther(version: string, entries: Record<string, string>): Promise<void>
  readOther(version: string): Promise<Record<string, string>>
}

declare global {
  interface Window {
    __zkmWalletStorage?: WalletStorageHook
    /** Written into the wallet database as it opens, before any read; `null` removes a key. */
    __zkmWalletSeed?: Record<string, string | null>
    /** {@link recordShown}'s report of a test id the page showed. */
    __e2eShown?: (testId: string) => Promise<void>
  }
}

const NO_HOOK = "no __zkmWalletStorage: the wallet was not built with VITE_E2E_WALLET_HOOK=true"

/**
 * The hook of the document now loaded. A page exit replaces the document, and the new one installs
 * its hook only once the wallet module runs, so a read right after a navigation waits for it.
 */
export async function waitForWalletHook(page: Page): Promise<void> {
  await page
    .waitForFunction(() => window.__zkmWalletStorage !== undefined, undefined, { timeout: 30_000 })
    .catch(() => {
      throw new Error(NO_HOOK)
    })
}

/** The wallet database's entries whose key starts with `prefix`. */
export async function walletEntries(page: Page, prefix = ""): Promise<Record<string, string>> {
  await waitForWalletHook(page)
  return page.evaluate(
    async ({ prefix, noHook }) => {
      const store = window.__zkmWalletStorage
      if (!store) throw new Error(noHook)
      await store.ready
      const entries: Record<string, string> = {}
      for (const key of await store.keys()) {
        const value = key.startsWith(prefix) ? await store.read(key) : null
        if (value !== null) entries[key] = value
      }
      return entries
    },
    { prefix, noHook: NO_HOOK },
  )
}

/** The records of the persistent store `name` among `entries`, in whichever namespace holds them. */
export function storedRecords<T>(entries: Record<string, string>, name: string): T[] {
  return Object.entries(entries)
    .filter(([key]) => key.includes(`acct/${name}/`))
    .map(([, value]) => JSON.parse(value) as T)
}

/** The rollup the e2e build's config profile names, whose wallet database a page opens. */
export async function profileRollupVersion(request: APIRequestContext): Promise<string> {
  // A per-test world serves its own profile in this process, which only `fetch` reaches (support/test.ts); the
  // shared stack serves the build's.
  const worldProfile = process.env.E2E_PROFILE_URL
  const profile = (await (worldProfile
    ? (await fetch(worldProfile)).json()
    : (await request.get(e2eBuildEnv.VITE_CONFIG_PROFILE_URL)).json())) as {
    shared: { rollupVersion: string | number }
  }
  return String(profile.shared.rollupVersion)
}

export async function walletStorageKeys(page: Page): Promise<string[]> {
  return Object.keys(await walletEntries(page))
}

export async function readWalletKey(page: Page, key: string): Promise<string | null> {
  await waitForWalletHook(page)
  return page.evaluate(
    async ({ key, noHook }) => {
      const store = window.__zkmWalletStorage
      if (!store) throw new Error(noHook)
      await store.ready
      return await store.read(key)
    },
    { key, noHook: NO_HOOK },
  )
}

/** Saves `value` under `key`, or removes the key when `value` is null; resolves once saved. */
export async function writeWalletKey(page: Page, key: string, value: string | null): Promise<void> {
  await waitForWalletHook(page)
  await page.evaluate(
    async ({ key, value, noHook }) => {
      const store = window.__zkmWalletStorage
      if (!store) throw new Error(noHook)
      await store.ready
      await (value === null ? store.remove(key) : store.write(key, value))
    },
    { key, value, noHook: NO_HOOK },
  )
}

/**
 * A value read under the account-scoped namespace `WebStorageAdapter` uses
 * (`obsidion.<storageId>.<key>`). Returns null before an account exists — the unscoped key is never
 * the right answer for an entered account.
 */
export async function readAccountStorage<T>(page: Page, key: string): Promise<T | null> {
  await waitForWalletHook(page)
  return page
    .evaluate(
      async ({ key, noHook }) => {
        const store = window.__zkmWalletStorage
        if (!store) throw new Error(noHook)
        await store.ready
        const id = await store.read("webwallet.storageId")
        const raw = id && (await store.read(`obsidion.${id}.${key}`))
        return raw ? (JSON.parse(raw) as unknown) : null
      },
      { key, noHook: NO_HOOK },
    )
    .catch((e: unknown) => {
      if (String(e).includes(NO_HOOK)) throw e
      return null // a navigation mid-read is not a failure
    }) as Promise<T | null>
}

/**
 * The bell's listed entries, as rendered: open the panel, read each row, close it again. The
 * analytics prompt is modal and opens once the name is confirmed, whenever that lands; it is
 * declined, as onboarding declines it, so it never covers the bell.
 */
export async function bellEntries(page: Page): Promise<{ title: string; description: string }[]> {
  const consent = page.locator("dialog.ww-consent-dialog")
  await page.addLocatorHandler(consent, () =>
    consent.getByRole("button", { name: "No thanks" }).click(),
  )
  try {
    const bell = page.getByRole("button", { name: "Notifications" })
    const opened = (await bell.getAttribute("aria-expanded")) !== "true"
    if (opened) await bell.click()
    const panel = page.getByRole("dialog", { name: "Notifications" })
    await panel.waitFor()
    const entries = await panel.locator(".zkm-notification-row__open").evaluateAll((rows) =>
      rows.map((row) => ({
        title: row.querySelector(".zkm-notification-row__title")?.textContent ?? "",
        description: row.querySelector(".zkm-notification-row__desc")?.textContent ?? "",
      })),
    )
    if (opened) await bell.click()
    return entries
  } finally {
    await page.removeLocatorHandler(consent)
  }
}

/** The account's records of the persistent store `name`: one per key under `acct/<name>/`. */
export async function readAccountRecords<T>(page: Page, name: string): Promise<T[]> {
  await waitForWalletHook(page)
  return page
    .evaluate(
      async ({ name, noHook }) => {
        const store = window.__zkmWalletStorage
        if (!store) throw new Error(noHook)
        await store.ready
        const id = await store.read("webwallet.storageId")
        if (!id) return []
        const prefix = `obsidion.${id}.acct/${name}/`
        const keys = (await store.keys()).filter((key) => key.startsWith(prefix))
        return Promise.all(keys.map(async (key) => JSON.parse((await store.read(key)) ?? "null")))
      },
      { name, noHook: NO_HOOK },
    )
    .catch((e: unknown) => {
      if (String(e).includes(NO_HOOK)) throw e
      return [] // a navigation mid-read is not a failure
    }) as Promise<T[]>
}
