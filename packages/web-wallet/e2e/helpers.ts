import { execFileSync } from "node:child_process"
import { expect, type BrowserContext, type Page } from "@playwright/test"
import { REGISTRATION_FEE, REGISTRATION_MIN } from "@obsidion/core/constants"
import { mineBlocks } from "./chain"

/**
 * Per-test budget. Nothing is expected to use this — it is the ceiling that turns a hang into a
 * report while the run is still worth reading. CI's worst spec is ~2 min with the prover off; a
 * local run with in-browser proving on is several times that, hence the headroom.
 */
export const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 600_000)

/**
 * Waiting on a chain-driven phase change — the relayer's deposit poll, its sweep, and the L1→L2
 * credit ripening in a mined block. The interval is wide on purpose: each mined block costs a slot
 * of chain time (CHAIN_SECONDS_PER_BLOCK in ./chain), so a tight poll would warp the chain by
 * hours over a suite run and walk the App Attest FPC into the next UTC day.
 */
export const CHAIN_POLL = { timeout: 180_000, intervals: [10_000] }

/**
 * PRF-capable virtual authenticator over CDP (roadmap U8: Chromium's
 * `hasPrf` works headless) — passkeys with real key derivation, no prompts.
 */
export async function addVirtualAuthenticator(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    } as never,
  })
}

/**
 * Wipe this origin's browser data the way a user clearing site data would — every storage backend,
 * not just `localStorage`.
 *
 * The PXE keeps its store in an OPFS-backed sqlite file, and it holds sync access handles for as
 * long as the app is mounted. Clearing `localStorage` out from under a LIVE PXE leaves a torn
 * pair — records gone, database still open and half-written — and the next boot fails with
 * `SQLITE_CORRUPT: database disk image is malformed`, which no amount of Retry recovers because
 * every attempt reopens the same corrupt file. So navigate away first (unmounting the app releases
 * the handles), then clear the origin over CDP, which reaches OPFS and IndexedDB as well.
 */
export async function wipeBrowserData(context: BrowserContext, page: Page): Promise<void> {
  const origin = new URL(page.url()).origin
  await page.goto("about:blank")
  const cdp = await context.newCDPSession(page)
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" })
}

// ── Registration deposit funding (L1) ─────────────────────────────────────────
//
// Registration is by deposit (registration-fee.md): the claim reserves the name and reveals a
// registration SIPA address; funding it on L1 is what registers the name (the relayer sweeps the
// deposit and runs `AccountRegistry.register`). The e2e funds that address with `cast`, using the
// sandbox fee token's mint owner (the oxide deployer: anvil #0 — `mint` is owner-gated).

const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
const L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
const MINT_KEY =
  process.env.E2E_MINT_KEY ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

type ManifestShared = {
  token: string
  accountRegistry: string
  registrationController?: string
}

async function manifestShared(): Promise<ManifestShared> {
  return ((await (await fetch(MANIFEST_URL)).json()) as { shared: ManifestShared }).shared
}

function readUint(address: string, fn: string): bigint {
  const out = execFileSync("cast", ["call", address, `${fn}()(uint256)`, "--rpc-url", L1_RPC], {
    encoding: "utf8",
  })
  // cast annotates decimals ("10000000000000000000 [1e19]"); the first word is the value.
  return BigInt(out.trim().split(/\s+/)[0]!)
}

/** What a registration deposit must cover: the deployment's minimum + fee (the signed terms the
 *  test-mode account-service issues mirror these immutables). The sandbox deploys the schedule at
 *  0; a deposit only counts as funded when non-zero, so fund the wallet's quote instead. */
async function registrationTotal(shared: ManifestShared): Promise<bigint> {
  const source = shared.registrationController ?? shared.accountRegistry
  const onChain = readUint(source, "REGISTRATION_MIN") + readUint(source, "REGISTRATION_FEE")
  return onChain > 0n ? onChain : REGISTRATION_MIN + REGISTRATION_FEE
}

function mint(token: string, to: string, amount: bigint): void {
  execFileSync(
    "cast",
    [
      "send",
      token,
      "mint(address,uint256)",
      to,
      amount.toString(),
      "--private-key",
      MINT_KEY,
      "--rpc-url",
      L1_RPC,
    ],
    { encoding: "utf8" },
  )
}

/** Fund `depositAddress` with exactly the registration total on the sandbox L1. Verifies the
 *  balance actually landed on the chain the rail reads — a mint that silently reverts or hits a
 *  shadow chain otherwise starves every downstream stage with no evidence. */
export async function fundRegistrationDeposit(depositAddress: string): Promise<void> {
  const shared = await manifestShared()
  const total = await registrationTotal(shared)
  mint(shared.token, depositAddress, total)
  const balance = readUint2(shared.token, `balanceOf(address)`, [depositAddress])
  const chainId = execFileSync("cast", ["chain-id", "--rpc-url", L1_RPC], {
    encoding: "utf8",
  }).trim()
  console.log(
    `[fundRegistrationDeposit] token=${shared.token} sipa=${depositAddress} ` +
      `minted=${total} balance=${balance} chainId=${chainId} rpc=${L1_RPC}`,
  )
  if (balance < total) {
    throw new Error(
      `registration funding did not land: balanceOf(${depositAddress})=${balance}, ` +
        `expected >= ${total} on ${L1_RPC} (chain ${chainId})`,
    )
  }
}

function readUint2(address: string, sig: string, args: string[]): bigint {
  const out = execFileSync(
    "cast",
    ["call", address, `${sig}(uint256)`, ...args, "--rpc-url", L1_RPC],
    { encoding: "utf8" },
  )
  return BigInt(out.trim().split(/\s+/)[0]!)
}

const bodyText = async (page: Page) => (await page.locator("body").innerText()).replace(/\s+/g, " ")

// PendingRegistrationStore key; WebStorageAdapter scopes it as `obsidion.<storageId>.<key>`.
const RECORDS_KEY = "@obsidion/pending-registration/records"

/** The durable registration record's fields the e2e asserts on. */
export interface StoredRegistrationRecord {
  tag: string
  phase: string
  sipaAddress: string
  broadcast: boolean
  fundedAt?: number
  sweptAt?: number
  retries: number
}

/** The open (or latest) durable registration record, read straight from localStorage. */
export function pendingRegistrationRecord(page: Page): Promise<StoredRegistrationRecord | null> {
  return page
    .evaluate((key) => {
      const id = localStorage.getItem("webwallet.storageId")
      const raw = id && localStorage.getItem(`obsidion.${id}.${key}`)
      if (!raw) return null
      const records = Object.values(JSON.parse(raw) as Record<string, unknown>)
      return (records[0] as StoredRegistrationRecord | undefined) ?? null
    }, RECORDS_KEY)
    .catch(() => null) // a navigation mid-read (funded instant-entry) is not a failure
}

/**
 * The pending step's revealed registration deposit address. The reveal waits on the passkey
 * ceremony + the NameClaim (and on PXE boot when it is still coming up), so the poll is generous.
 */
export async function revealedDepositAddress(page: Page, timeoutMs = 300_000): Promise<string> {
  await expect
    .poll(async () => (await bodyText(page)).match(/0x[0-9a-fA-F]{40}/)?.[0] ?? "", {
      timeout: timeoutMs,
    })
    .toMatch(/^0x/)
  return (await bodyText(page)).match(/0x[0-9a-fA-F]{40}/)![0]
}

/**
 * Drive the full onboarding flow and land on the wallet home. Each stage transition is an on-chain
 * assertion: the register dialog is reached after a live Registry claim-status read; the deposit
 * address is revealed once the durable record + signed NameClaim exist; funding the address on L1
 * is what the deposit watch turns into instant access ("All set!" → carousel → home). Confirmation
 * — the relayer's sweep writing the Registry — is proven separately below, by waiting for the
 * background detection tick to settle the identity and cache the NameClaim artifacts.
 *
 * Returns the account's L2 address from the persisted identity.
 */
export async function onboard(
  page: Page,
  handle: string,
  flowTimeout: number,
  opts?: { consent?: "grant" | "decline" },
): Promise<string> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  // The claim-link handle prefills the input; Unlock access adopts it directly and the claim
  // status is a real Registry read. It opens the register dialog with the deposit terms.
  await page.getByTestId("unlock-access").click()
  await expect(page.getByRole("heading", { name: `Register @${handle}` })).toBeVisible({
    timeout: 30_000,
  })
  // Deposit: real passkey ceremony, then the claim chains automatically on the same spinner and
  // the pending step reveals the registration deposit address.
  await page.getByRole("button", { name: /^Deposit/ }).click()
  const depositAddress = await revealedDepositAddress(page)
  // The deferred SIPA broadcast is what the relayer sweeps from — wait for it to land before
  // funding, so a broadcast failure surfaces here instead of as a sweep that never comes.
  await expect
    .poll(async () => (await pendingRegistrationRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  await fundRegistrationDeposit(depositAddress)
  // The deposit covers the quote, so entry is instant — before the relayer's sweep.
  await expect(page.getByTestId("all-set")).toBeVisible({ timeout: 180_000 })
  // Onboarding carousel: two Next slides, then "Let's go!" opens the analytics consent
  // prompt — the last gate before Home. Decline by default so other specs send nothing.
  await page.getByRole("button", { name: /^Next/ }).click()
  await page.getByRole("button", { name: /^Next/ }).click()
  await page.getByRole("button", { name: /Let's go!/ }).click()
  await expect(page.getByRole("heading", { name: "Help improve zk.money" })).toBeVisible()
  await page
    .getByRole("button", {
      name: (opts?.consent ?? "decline") === "grant" ? "Share anonymous data" : "No thanks",
    })
    .click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: flowTimeout })
  const address = await page.evaluate(
    () => JSON.parse(localStorage.getItem("webwallet.identity")!).address as string,
  )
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
  expect(await hasCachedNameClaim(page, address, 120_000)).toBe(true)
  return address
}

/**
 * One read of whether the stored identity has lost its `pending` flag. Onboarding saves the
 * identity when the deposit is seen (instant access); a detection tick drops the flag once the
 * Registry resolves the name to the account, so this is where the e2e proves the sweep landed. A
 * retracted identity (the name race was lost) reads as unsettled.
 */
export function isIdentitySettled(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("webwallet.identity")
    return raw ? (JSON.parse(raw) as { pending?: boolean }).pending !== true : false
  })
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
    const cached = await page.evaluate((addr) => {
      // WebStorageAdapter scopes account keys as `obsidion.<storageId>.<key>`; an entered
      // account always has an id, so never fall back to the unscoped key.
      const id = localStorage.getItem("webwallet.storageId")
      const raw = id && localStorage.getItem(`obsidion.${id}.obsidion_name_claims`)
      if (!raw) return false
      return (JSON.parse(raw) as Record<string, unknown>)[addr.toLowerCase()] !== undefined
    }, address)
    if (cached || Date.now() >= deadline) return cached
    await page.waitForTimeout(1_000)
  }
}

// Benign console.errors during a heavy boot — not app failures. The ContractService
// getInstance line is an expected first-call path; "externalized for browser" is a
// vite polyfill notice; a bare resource 404 (no stack, asset/network noise) is not a
// JS error. Real JS errors and uncaught exceptions (pageerror) still fail the test.
const BENIGN_CONSOLE_ERROR =
  /getInstance requires at least storage|externalized for browser|Failed to load resource/i

/** Collects genuine page console errors + uncaught exceptions for end-of-test assertion. */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("console", (msg) => {
    const text = msg.text()
    if (msg.type() === "error" && !BENIGN_CONSOLE_ERROR.test(text)) errors.push(text.slice(0, 300))
  })
  page.on("pageerror", (err) => errors.push(String(err).slice(0, 300)))
  return errors
}

/**
 * Pipes browser console warnings/errors + uncaught exceptions to the test's
 * stdout, so a long flow that stalls (e.g. a failed background TEE connect)
 * is diagnosable from the CI log without a trace artifact.
 */
export function forwardBrowserProblems(page: Page): void {
  page.on("console", (msg) => {
    const type = msg.type()
    if (type !== "error" && type !== "warning") return
    const text = msg.text()
    if (BENIGN_CONSOLE_ERROR.test(text)) return
    console.log(`[browser:${type}] ${text.slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[browser:pageerror] ${String(err).slice(0, 500)}`))
}
