/**
 * The signup walk every funded spec starts from, plus the durable records that prove each stage
 * landed on-chain rather than just on screen.
 */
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

/** The durable registration record's fields the e2e asserts on. */
export interface StoredRegistrationRecord {
  /** The predicted L1 OxideAccount. */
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

/** The active account's registration records, newest first. */
async function registrationRecords(page: Page): Promise<StoredRegistrationRecord[]> {
  const records = await readAccountRecords<StoredRegistrationRecord>(page, "registrations")
  return records.sort((a, b) => b.startTime - a.startTime)
}

/** The stored quote of the newest registration holding one. */
const termsSnapshot = async (page: Page) =>
  (await registrationRecords(page)).find((r) => r.terms)?.terms ?? null

/** The signed schedule the wallet stored at claim time, once it is there. */
export async function storedRegistrationTerms(
  page: Page,
  timeoutMs = 30_000,
): Promise<{ fee: string; minDeposit: string; feeWaived: boolean }> {
  await expect.poll(() => termsSnapshot(page), { timeout: timeoutMs }).not.toBeNull()
  return (await termsSnapshot(page)) as never
}

/** The account's newest durable registration record. */
export async function pendingRegistrationRecord(
  page: Page,
): Promise<StoredRegistrationRecord | null> {
  return (await registrationRecords(page))[0] ?? null
}

/**
 * The registration sheet is open and showing this tag.
 *
 * The heading names the route the tag takes, waived or bought, and the tag sits beside it in its
 * own pill rather than inside the heading. One string cannot cover both routes, so match the
 * heading by either name and assert the tag separately.
 */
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

/**
 * How long a page's first screen may take after it loads: its first boot compiles the PXE's
 * WebAssembly, seconds alone and longer on a host running every test at once (scripts/test-all.sh).
 */
export const FIRST_LOAD_MS = 60_000

/** How a signup goes up to its broadcast. */
export interface SignUpOptions {
  posture?: "laptop" | "phone"
  /** A laptop's pick on its sheet; the default takes the phone route. */
  route?: "local"
  /** False when the spec keeps the broadcast off L2: the signup then waits only for the address. */
  broadcast?: false
  /** Runs once the passkey is made, before the claim, in place of passing the ready card. */
  afterPasskey?: (page: Page) => Promise<void>
}

/**
 * Drive the signup up to its broadcast and stop there, the registration unfunded. Each stage
 * transition is an on-chain assertion: the register dialog is reached after a live Registry
 * claim-status read; the claim enters the wallet, whose activation card keeps the tag and opens the
 * deposit screen, which broadcasts the registration address.
 *
 * Returns the registration record once its broadcast landed.
 */
export async function signUpToBroadcast(
  page: Page,
  handle: string,
  opts?: SignUpOptions,
): Promise<StoredRegistrationRecord> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  // The claim-link handle prefills the input; Unlock access adopts it directly and the claim
  // status is a real Registry read. It opens the register dialog with the deposit terms.
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  // Deposit: real passkey ceremony, then the claim chains automatically on the same spinner and
  // enters the wallet. A laptop holds at the phone steps first; a phone's passkey opens at once.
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
  // Home's deposit screen keeps the claimed tag and broadcasts the registration address.
  await openActivationDeposit(page)
  // The deferred SIPA broadcast is what the relayer sweeps from — wait for it to land before
  // funding, so a broadcast failure surfaces here instead of as a sweep that never comes.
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

/**
 * Drive the full onboarding flow and land on the wallet home: {@link signUpToBroadcast}, then the
 * registration address funded on L1, which is what the relayer sweeps. Confirmation — the sweep
 * writing the Registry — is proven by waiting for the background detection tick to settle the
 * identity and cache the NameClaim artifacts.
 *
 * Returns the account's L2 address from the persisted identity.
 */
export async function onboard(
  page: Page,
  handle: string,
  flowTimeout: number,
  opts?: SignUpOptions & {
    consent?: "grant" | "decline"
    /** Funds the revealed address; the default sends the deployment's standard total. */
    fund?: (depositAddress: string) => Promise<void>
  },
): Promise<string> {
  const { sipaAddress } = await signUpToBroadcast(page, handle, opts)
  await (opts?.fund ?? fundRegistrationDeposit)(sipaAddress)
  // Once the deposit is seen the deposit screen hands back to Home — before the relayer's sweep.
  // Home's balance label: the word, or the account pill where the profile lists a savings asset.
  await expect(homeScreen(page)).toBeVisible({ timeout: 180_000 })
  const address = (
    JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as { address: string }
  ).address
  expect(address).toMatch(/^0x/)
  // Settlement rides the relayer's sweep plus the L1→L2 credit, whose message ripens only in a
  // mined L2 block — nothing mines on its own under --no-ticker, so mine one between reads. The
  // only genuine wait here is the relayer's poll cycle.
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return isIdentitySettled(page)
    }, CHAIN_POLL)
    .toBe(true)
  // The settled identity's passkey-name hint lands a moment later, behind the identity map's
  // lock. A reload before it would ask for the name on the next plain /enter.
  await expect.poll(() => passkeyNameHint(page), { timeout: 30_000 }).toBe(handle)
  expect(await hasCachedNameClaim(page, address, 120_000)).toBe(true)
  // Onboarding ends at the confirmed tag, and the wallet then asks once about usage analytics.
  // Decline by default so other specs send no usage events.
  const consent = page.getByRole("heading", { name: "Help improve zk.money" })
  await expect(consent).toBeVisible({ timeout: flowTimeout })
  await page
    .getByRole("button", {
      name: (opts?.consent ?? "decline") === "grant" ? "Share usage data" : "No thanks",
    })
    .click()
  // The dialog closes once the answer is stored; a reload before that loses it.
  await expect(consent).toBeHidden()
  return address
}

/**
 * Home's deposit screen, from its activation card. A signup hands Home its deposit sheet already
 * open, which covers the card; the card's button opens it only when no sheet is up.
 */
export async function openActivationDeposit(page: Page, timeout = 180_000): Promise<void> {
  const deposit = page.getByTestId("activation-deposit")
  await deposit.waitFor({ timeout })
  if ((await page.locator("dialog[open]").count()) > 0) return
  await deposit.click({ timeout })
}

/** The passkey-ready card a new passkey opens on: carry on without a backup, as most people do. */
export async function passReadyCard(page: Page, timeout = 180_000): Promise<void> {
  await page.getByTestId("signup-ready-continue").click({ timeout })
}

/**
 * The passkey-ready card's other way on: a backup passkey on the same authenticator, made before the
 * claim, which the registration then installs beside the sign-up passkey.
 */
export async function addBackupAtSignUp(page: Page, timeout = 180_000): Promise<void> {
  await page.getByTestId("signup-ready-backup").click({ timeout })
  await page.getByTestId("signup-backup-add").click()
  await page.getByTestId("signup-account-ready-continue").click({ timeout })
}

/** The name the identity map remembers for the session's passkey, or null. */
export async function passkeyNameHint(page: Page): Promise<string | null> {
  const credentialId = await readWalletKey(page, "webwallet.credentialId")
  const raw = await readWalletKey(page, "obsidion.obsidion_web_passkey_identity_map")
  if (!credentialId || !raw) return null
  const map = JSON.parse(raw) as { entries?: Record<string, { usertag?: string }> }
  return map.entries?.[credentialId]?.usertag ?? null
}

/**
 * One read of whether the stored identity has lost its `pending` flag. Onboarding saves the
 * identity when the deposit is seen (instant access); a detection tick drops the flag once the
 * Registry resolves the name to the account, so this is where the e2e proves the sweep landed. A
 * retracted identity (the name race was lost) reads as unsettled.
 */
export async function isIdentitySettled(page: Page): Promise<boolean> {
  const raw = await readWalletKey(page, "webwallet.identity")
  if (!raw) return false
  // The wallet derives it as `isTagPresentationPending` does: the tag's newest record is confirmed,
  // and owes no recovery notice.
  const identity = JSON.parse(raw) as { handle?: string; address: string }
  const record = (await registrationRecords(page)).find(
    (r) =>
      r.tag === identity.handle && r.l2Address.toLowerCase() === identity.address.toLowerCase(),
  )
  // A tag with no record is unknown, never settled.
  if (!record) return !identity.handle
  const recoveryOwed = record.notice?.recovery === true && record.notice.acknowledged !== true
  return record.phase === "confirmed" && !recoveryOwed
}

/** {@link isIdentitySettled}, polled — for callers that mine their own blocks. */
export async function hasSettledIdentity(page: Page, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await isIdentitySettled(page)) return true
    if (Date.now() >= deadline) return false
    await page.waitForTimeout(1_000)
  }
}

/**
 * Whether the device cached this account's NameClaim artifacts, waiting up to `timeoutMs` for the
 * entry: the detection tick writes it from the Registry's `NameClaimed` log when the claim
 * confirms, which can land a few polls after onboarding hands over to home.
 *
 * A CACHE, not a pending-work flag: `NameClaimStore` persists through `WebStorageAdapter`, and the
 * same artifacts are recoverable from that log if it is ever missing.
 */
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
