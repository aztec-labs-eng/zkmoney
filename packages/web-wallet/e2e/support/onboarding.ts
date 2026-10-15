/**
 * The signup walk every funded spec starts from, plus the durable records that prove each stage
 * landed on-chain rather than just on screen.
 */
import { expect, type Page } from "@playwright/test"
import { CHAIN_POLL, mineBlocks } from "./chain"
import { continuePastPhoneSteps, readAccountStorage, readWalletKey, walletEntries } from "./browser"
import { fundRegistrationDeposit } from "./l1"

// registrationTerms.ts: one key per `account:tag`, all under this prefix (the legacy single key
// is the prefix itself).
const TERMS_KEY = "webwallet.registration.terms"

/** The stored quote, whichever registration on this device holds one. */
const termsSnapshot = async (page: Page) =>
  Object.values(await walletEntries(page, TERMS_KEY))[0] ?? null

/** The signed schedule the wallet stored at claim time, once it is there. */
export async function storedRegistrationTerms(
  page: Page,
  timeoutMs = 30_000,
): Promise<{ fee: string; minDeposit: string; feeWaived: boolean }> {
  await expect.poll(() => termsSnapshot(page), { timeout: timeoutMs }).not.toBeNull()
  return JSON.parse((await termsSnapshot(page))!) as never
}

// PendingRegistrationStore key; WebStorageAdapter scopes it as `obsidion.<storageId>.<key>`.
const RECORDS_KEY = "@obsidion/pending-registration/records"

/** The durable registration record's fields the e2e asserts on. */
export interface StoredRegistrationRecord {
  /** The predicted L1 OxideAccount the record is keyed by. */
  account: string
  tag: string
  phase: string
  sipaAddress: string
  broadcast: boolean
  fundedAt?: number
  sweptAt?: number
  retries: number
}

/** The open (or latest) durable registration record. */
export async function pendingRegistrationRecord(
  page: Page,
): Promise<StoredRegistrationRecord | null> {
  const records = await readAccountStorage<Record<string, StoredRegistrationRecord>>(
    page,
    RECORDS_KEY,
  )
  return records ? Object.values(records)[0] ?? null : null
}

/**
 * The pending step's revealed registration deposit address. The reveal waits on the passkey
 * ceremony + the NameClaim (and on PXE boot when it is still coming up), so the poll is generous.
 */
export async function revealedDepositAddress(page: Page, timeoutMs = 300_000): Promise<string> {
  // The row shows the address abbreviated so it can be eyeballed against a wallet's own display,
  // and carries the full 40 hex characters on the copy control instead. Read it there: the visible
  // text has no complete address to scrape.
  // Two waits, because they fail for different reasons. The row itself is a render, so a minute
  // is generous; the address inside it waits on the ceremony, the PXE boot and the claim. Folding
  // them into one long wait is what let a wrong locator take five minutes to report.
  await expect(page.locator(".ww-send-to")).toBeVisible({ timeout: 60_000 })
  const copy = page.getByRole("button", { name: /^Copy deposit address 0x[0-9a-fA-F]{40}$/ })
  await expect(copy).toBeVisible({ timeout: timeoutMs })
  const label = (await copy.getAttribute("aria-label")) ?? ""
  return label.match(/0x[0-9a-fA-F]{40}/)![0]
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
 * Drive the full onboarding flow and land on the wallet home. Each stage transition is an on-chain
 * assertion: the register dialog is reached after a live Registry claim-status read; the claim
 * enters the wallet, whose activation card keeps the tag and opens the deposit screen, which
 * broadcasts the registration address; funding it on L1 is what the relayer sweeps. Confirmation
 * — the sweep writing the Registry — is proven by waiting for the background detection tick to
 * settle the identity and cache the NameClaim artifacts.
 *
 * Returns the account's L2 address from the persisted identity.
 */
export async function onboard(
  page: Page,
  handle: string,
  flowTimeout: number,
  opts?: {
    consent?: "grant" | "decline"
    /** Funds the revealed address; the default sends the deployment's standard total. */
    fund?: (depositAddress: string) => Promise<void>
    posture?: "laptop" | "phone"
    /** A laptop's pick on its sheet; the default takes the phone route. */
    route?: "local"
  },
): Promise<string> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  // The claim-link handle prefills the input; Unlock access adopts it directly and the claim
  // status is a real Registry read. It opens the register dialog with the deposit terms.
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  // Deposit: real passkey ceremony, then the claim chains automatically on the same spinner and
  // enters the wallet. A laptop holds at the phone steps first; a phone's passkey opens at once.
  await page.getByRole("button", { name: /^Deposit/ }).click()
  if (opts?.posture !== "phone") {
    if (opts?.route === "local")
      await page.getByTestId("phone-steps-local").click({ timeout: 60_000 })
    else await continuePastPhoneSteps(page)
  }
  // Home's activation card: keep the claimed tag (the pick's default), then open the deposit
  // screen, which broadcasts the registration address.
  await page.getByTestId("activation-pick-tag").click({ timeout: 180_000 })
  await page.getByTestId("pick-tag-continue").click()
  // The pick's Continue sits on the card's bottom edge, where its hover lift never settles.
  await page.mouse.move(0, 0)
  await page.getByTestId("activation-deposit").click()
  // The deferred SIPA broadcast is what the relayer sweeps from — wait for it to land before
  // funding, so a broadcast failure surfaces here instead of as a sweep that never comes.
  await expect
    .poll(async () => (await pendingRegistrationRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  const depositAddress = (await pendingRegistrationRecord(page))!.sipaAddress
  await (opts?.fund ?? fundRegistrationDeposit)(depositAddress)
  // Once the deposit is seen the deposit screen hands back to Home — before the relayer's sweep.
  // Home's balance label: the word, or the account pill where the profile lists a savings asset.
  await expect(page.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: 180_000 })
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
      name: (opts?.consent ?? "decline") === "grant" ? "Share anonymous data" : "No thanks",
    })
    .click()
  // The dialog closes once the answer is stored; a reload before that loses it.
  await expect(consent).toBeHidden()
  return address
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
  return raw ? (JSON.parse(raw) as { pending?: boolean }).pending !== true : false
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
    const claims = await readAccountStorage<Record<string, unknown>>(page, "obsidion_name_claims")
    const cached = !!claims && claims[address.toLowerCase()] !== undefined
    if (cached || Date.now() >= deadline) return cached
    await page.waitForTimeout(1_000)
  }
}
