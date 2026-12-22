import { expect, type Page } from "@playwright/test"
import { CHAIN_POLL, mineBlocks } from "./chain"
import {
  chooseSignUpOption,
  continuePastPhoneSteps,
  readAccountRecords,
  readWalletKey,
} from "./browser"
import { fundRegistrationDeposit } from "./l1"
import { homeScreen } from "./wallet"

export interface StoredRegistrationRecord {
  account: string
  tag: string
  l2Address: string
  startTime: number
  phase: string
  sipaAddress: string
  broadcast: boolean
  fundedAt?: number
  sweptAt?: number
  retries: number
  terms?: Record<string, unknown>
  notice?: { recovery?: true; acknowledged?: true }
}

async function registrationRecords(page: Page): Promise<StoredRegistrationRecord[]> {
  const records = await readAccountRecords<StoredRegistrationRecord>(page, "registrations")
  return records.sort((a, b) => b.startTime - a.startTime)
}

const termsSnapshot = async (page: Page) =>
  (await registrationRecords(page)).find((r) => r.terms)?.terms ?? null

export async function storedRegistrationTerms(
  page: Page,
  timeoutMs = 30_000,
): Promise<{ fee: string; minDeposit: string; feeWaived: boolean }> {
  await expect.poll(() => termsSnapshot(page), { timeout: timeoutMs }).not.toBeNull()
  return (await termsSnapshot(page)) as never
}

export async function pendingRegistrationRecord(
  page: Page,
): Promise<StoredRegistrationRecord | null> {
  return (await registrationRecords(page))[0] ?? null
}

export async function expectRegistrationSheet(
  page: Page,
  handle: string,
  timeoutMs = 30_000,
): Promise<void> {
  await expect(
    page.getByRole("heading", { name: /^(Activate account|Get instant access)$/ }),
  ).toBeVisible({ timeout: timeoutMs })
  await expect(page.getByText(`@${handle}`, { exact: true })).toBeVisible()
}

export const FIRST_LOAD_MS = 60_000

export interface SignUpOptions {
  posture?: "laptop" | "phone"
  route?: "local"
  broadcast?: false
  afterPasskey?: (page: Page) => Promise<void>
}

export async function signUpToBroadcast(
  page: Page,
  handle: string,
  opts?: SignUpOptions,
): Promise<StoredRegistrationRecord> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await page.getByRole("button", { name: /^Deposit/ }).click()
  if (opts?.posture !== "phone") {
    if (opts?.route === "local") {
      const proceed = page.getByTestId("phone-steps-continue")
      await expect(proceed).toBeVisible({ timeout: 60_000 })
      await chooseSignUpOption(page, "computer")
      await expect(page.getByTestId("phone-steps")).toHaveAttribute("data-choice", "computer")
      await proceed.click()
    } else await continuePastPhoneSteps(page)
  }
  await (opts?.afterPasskey ?? passReadyCard)(page)
  await openActivationDeposit(page)
  await expect
    .poll(
      async () => {
        const record = await pendingRegistrationRecord(page)
        return opts?.broadcast === false ? !!record?.sipaAddress : record?.broadcast
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  return (await pendingRegistrationRecord(page))!
}

export async function onboard(
  page: Page,
  handle: string,
  flowTimeout: number,
  opts?: SignUpOptions & {
    consent?: "grant" | "decline"
    fund?: (depositAddress: string) => Promise<void>
  },
): Promise<string> {
  const { sipaAddress } = await signUpToBroadcast(page, handle, opts)
  await (opts?.fund ?? fundRegistrationDeposit)(sipaAddress)
  await expect(homeScreen(page)).toBeVisible({ timeout: 180_000 })
  const address = (
    JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as { address: string }
  ).address
  expect(address).toMatch(/^0x/)
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return isIdentitySettled(page)
    }, CHAIN_POLL)
    .toBe(true)
  await expect.poll(() => passkeyNameHint(page), { timeout: 30_000 }).toBe(handle)
  expect(await hasCachedNameClaim(page, address, 120_000)).toBe(true)
  const consent = page.getByRole("heading", { name: "Help improve zk.money" })
  await expect(consent).toBeVisible({ timeout: flowTimeout })
  await page
    .getByRole("button", {
      name: (opts?.consent ?? "decline") === "grant" ? "Share usage data" : "No thanks",
    })
    .click()
  await expect(consent).toBeHidden()
  return address
}

export async function openActivationDeposit(page: Page, timeout = 180_000): Promise<void> {
  const deposit = page.getByTestId("activation-deposit")
  await deposit.waitFor({ timeout })
  if ((await page.locator("dialog[open]").count()) > 0) return
  await deposit.click({ timeout })
}

export async function passReadyCard(page: Page, timeout = 180_000): Promise<void> {
  await page.getByTestId("signup-ready-continue").click({ timeout })
}

export async function addBackupAtSignUp(page: Page, timeout = 180_000): Promise<void> {
  await page.getByTestId("signup-ready-backup").click({ timeout })
  await page.getByTestId("signup-backup-add").click()
  await page.getByTestId("signup-account-ready-continue").click({ timeout })
}

export async function passkeyNameHint(page: Page): Promise<string | null> {
  const credentialId = await readWalletKey(page, "webwallet.credentialId")
  const raw = await readWalletKey(page, "obsidion.obsidion_web_passkey_identity_map")
  if (!credentialId || !raw) return null
  const map = JSON.parse(raw) as { entries?: Record<string, { usertag?: string }> }
  return map.entries?.[credentialId]?.usertag ?? null
}

export async function isIdentitySettled(page: Page): Promise<boolean> {
  const raw = await readWalletKey(page, "webwallet.identity")
  if (!raw) return false
  const identity = JSON.parse(raw) as { handle?: string; address: string }
  const record = (await registrationRecords(page)).find(
    (r) =>
      r.tag === identity.handle && r.l2Address.toLowerCase() === identity.address.toLowerCase(),
  )
  if (!record) return !identity.handle
  const recoveryOwed = record.notice?.recovery === true && record.notice.acknowledged !== true
  return record.phase === "confirmed" && !recoveryOwed
}

export async function hasSettledIdentity(page: Page, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await isIdentitySettled(page)) return true
    if (Date.now() >= deadline) return false
    await page.waitForTimeout(1_000)
  }
}

export async function hasCachedNameClaim(
  page: Page,
  address: string,
  timeoutMs = 60_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const claims = await readAccountRecords<{ address: string }>(page, "nameClaims")
    const cached = claims.some((claim) => claim.address.toLowerCase() === address.toLowerCase())
    if (cached || Date.now() >= deadline) return cached
    await page.waitForTimeout(1_000)
  }
}
