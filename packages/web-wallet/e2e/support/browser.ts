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

export const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 600_000)

export const bodyText = async (page: Page) =>
  (await page.locator("body").innerText()).replace(/\s+/g, " ")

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

export async function continuePastPhoneSteps(page: Page, timeout = 60_000): Promise<void> {
  const proceed = page.getByTestId("phone-steps-continue")
  await expect(proceed).toBeVisible({ timeout })
  await chooseSignUpOption(page, "phone")
  await proceed.click({ timeout })
}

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

export const signInPrompt = (page: Page): Locator =>
  page
    .getByTestId("sign-in-show-passkeys")
    .or(page.getByRole("button", { name: "Unlock with passkey" }))

export async function continueSignIn(page: Page, timeout = 60_000): Promise<void> {
  await signInPrompt(page).first().click({ timeout })
}

export async function afterOnePrompt(page: Page, landed: Locator, timeout: number): Promise<void> {
  const again = page.getByTestId("approve-again")
  await expect(landed.or(again).first()).toBeVisible({ timeout })
  expect(await again.isVisible(), "the sign-in asked for the passkey a second time").toBe(false)
}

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

export async function hideL1AccountCode(page: Page, rpcUrl: string) {
  const origin = new URL(rpcUrl).origin
  const deployed: string[] = []
  let hiding = true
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

export async function unlockIfLocked(
  page: Page,
  settled: Locator,
  timeout = 120_000,
): Promise<void> {
  const prompt = signInPrompt(page)
  await expect(prompt.or(settled).first()).toBeVisible({ timeout })
  if (await prompt.first().isVisible()) await continueSignIn(page)
}

export type AuthenticatorPosture = "laptop" | "phone" | "laptop-local"

export type VirtualAuthenticator = { cdp: CDPSession; authenticatorId: string }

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

export async function assertionCount({
  cdp,
  authenticatorId,
}: VirtualAuthenticator): Promise<number> {
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId })
  return credentials.reduce((total, credential) => total + credential.signCount, 0)
}

export async function releaseWalletStores(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin
  await page.goto("about:blank")
  await page.goto(`${origin}/favicon.png`)
  await expect
    .poll(() => page.evaluate(async () => (await navigator.locks.query()).held?.length), {
      timeout: 30_000,
      intervals: [100, 250],
    })
    .toBe(0)
  return origin
}

export async function wipeBrowserData(context: BrowserContext, page: Page): Promise<void> {
  const origin = await releaseWalletStores(page)
  const cdp = await context.newCDPSession(page)
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" })
  await page.addInitScript(() => {
    window.__zkmWalletSeed = {
      ...window.__zkmWalletSeed,
      "obsidion.obsidion_config:analyticsConsent": "false",
    }
  })
}

export async function raceErrorModal(page: Page, successText: string | RegExp, timeout = 300_000) {
  const success = page.getByText(successText)
  const alert = page.getByRole("alertdialog").filter({ visible: true })
  await success.filter({ visible: true }).or(alert).first().waitFor({ timeout })
  if ((await alert.count()) > 0) {
    throw new Error(
      `flow surfaced an error instead of "${successText}": ${(await bodyText(page)).slice(0, 400)}`,
    )
  }
  const matches = await success.count()
  if (matches > 1) throw new Error(`"${successText}" matches ${matches} elements`)
}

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
    __zkmWalletSeed?: Record<string, string | null>
    __e2eShown?: (testId: string) => Promise<void>
  }
}

const NO_HOOK = "no __zkmWalletStorage: the wallet was not built with VITE_E2E_WALLET_HOOK=true"

export async function waitForWalletHook(page: Page): Promise<void> {
  await page
    .waitForFunction(() => window.__zkmWalletStorage !== undefined, undefined, { timeout: 30_000 })
    .catch(() => {
      throw new Error(NO_HOOK)
    })
}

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

export function storedRecords<T>(entries: Record<string, string>, name: string): T[] {
  return Object.entries(entries)
    .filter(([key]) => key.includes(`acct/${name}/`))
    .map(([, value]) => JSON.parse(value) as T)
}

export async function profileRollupVersion(request: APIRequestContext): Promise<string> {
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
      return null
    }) as Promise<T | null>
}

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
      return []
    }) as Promise<T[]>
}
