/**
 * The few web wallet and sandbox steps the engine page's tests need around it: a virtual passkey,
 * onboarding a name through the web wallet's own pages, funding its deposit address on L1, and
 * moving the local chain. The web wallet runs as a built page on WALLET_URL with its e2e storage
 * hook (README.md); nothing here imports it.
 */
import { randomBytes } from "node:crypto"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import { expect, type BrowserContext, type Page } from "@playwright/test"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

const NODE = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
const MANIFEST = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
/** anvil #0, which may mint the sandbox's fee token. */
const MINT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

export const FLOW_TIMEOUT = 600_000
/** Mines a block between reads: a credit ripens in a block, and the sandbox mines none on its own. */
export const CHAIN_POLL = { timeout: 180_000, intervals: [2_000] }

/** A name no earlier run took. */
export const freshHandle = (prefix: string) => prefix + randomBytes(6).toString("hex")

async function nodeDebug(method: string, params: unknown[] = []) {
  const res = await fetch(NODE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: `nodeDebug_${method}`, params }),
  })
  const raw = await res.text()
  // The debug builder sometimes loses a race with the sequencer; the next block wins it.
  if (/runBuild returned undefined/.test(raw)) return
  const body = JSON.parse(raw) as { error?: { message?: string } }
  if (!res.ok || body.error) throw new Error(`nodeDebug_${method}: ${body.error?.message ?? raw}`)
}

export async function mineBlocks(count = 1) {
  for (let i = 0; i < count; i++) await nodeDebug("mineBlock")
}

export const warpChainBy = (seconds: number) => nodeDebug("warpL2TimeAtLeastBy", [seconds])
export const warpChainTo = (unixSeconds: number) => nodeDebug("warpL2TimeAtLeastTo", [unixSeconds])

/** A laptop's security key that holds resident passkeys with PRF, as the web wallet's suite uses. */
export async function addVirtualAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  })
  return { cdp, authenticatorId }
}

/** Prints a page's errors and uncaught exceptions under `label`. */
export function logProblems(page: Page, label: string) {
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(`[${label}:error] ${msg.text().slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[${label}:pageerror] ${String(err).slice(0, 500)}`))
}

interface WalletStorage {
  ready: Promise<void>
  read(key: string): Promise<string | null>
  keys(): Promise<string[]>
}

/** A key of the web wallet's own database, through the hook its e2e build installs. */
export async function walletKey(page: Page, key: string): Promise<string | null> {
  await page.waitForFunction(() => "__zkmWalletStorage" in window, undefined, { timeout: 30_000 })
  return page.evaluate(async (key) => {
    const store = (window as unknown as { __zkmWalletStorage: WalletStorage }).__zkmWalletStorage
    await store.ready
    return store.read(key)
  }, key)
}

/** The signed-in account's records of the web wallet's persistent store `name`. */
export async function accountRecords<T>(page: Page, name: string): Promise<T[]> {
  await page.waitForFunction(() => "__zkmWalletStorage" in window, undefined, { timeout: 30_000 })
  return page
    .evaluate(async (name) => {
      const store = (window as unknown as { __zkmWalletStorage: WalletStorage }).__zkmWalletStorage
      await store.ready
      const id = await store.read("webwallet.storageId")
      if (!id) return []
      const prefix = `obsidion.${id}.acct/${name}/`
      const keys = (await store.keys()).filter((key) => key.startsWith(prefix))
      return Promise.all(keys.map(async (key) => JSON.parse((await store.read(key)) ?? "null")))
    }, name)
    .catch(() => []) as Promise<T[]>
}

interface RegistrationRecord {
  tag: string
  l2Address: string
  startTime: number
  phase: string
  sipaAddress: string
  broadcast: boolean
}

/** The account's newest registration record. */
export const newestRegistration = async (page: Page) =>
  (await accountRecords<RegistrationRecord>(page, "registrations")).sort(
    (a, b) => b.startTime - a.startTime,
  )[0]

/** Whether the web wallet's identity is out of `pending`: its name's registration confirmed. */
export async function identitySettled(page: Page): Promise<boolean> {
  const raw = await walletKey(page, "webwallet.identity")
  if (!raw) return false
  const identity = JSON.parse(raw) as { handle?: string; address: string }
  const record = (await accountRecords<RegistrationRecord>(page, "registrations")).find(
    (r) =>
      r.tag === identity.handle && r.l2Address.toLowerCase() === identity.address.toLowerCase(),
  )
  return record?.phase === "confirmed"
}

/** The web wallet's home balance as it reads on screen. */
export async function walletBalance(page: Page): Promise<number> {
  const text = await page.getByTestId("wallet-balance").innerText()
  return Number.parseFloat(text.replace(/[^0-9.]/g, "")) || 0
}

/** A laptop holds a passkey ceremony at its creation sheet; this picks the phone and presses on. */
export async function continuePastPhoneSteps(page: Page) {
  const proceed = page.getByTestId("phone-steps-continue")
  await expect(proceed).toBeVisible({ timeout: 60_000 })
  const sheet = page.getByTestId("phone-steps")
  const trigger = page.getByTestId("phone-steps-choice")
  if ((await sheet.getAttribute("data-choice")) !== "phone" && (await trigger.isVisible())) {
    await trigger.click()
    await page.getByTestId("phone-steps-option-phone").click()
  }
  await proceed.click()
}

/** The sandbox's token on L1: what a deposit address sweeps and a withdrawal releases. */
async function sandboxToken(): Promise<Address> {
  const deployments = oxideManifestEntries(await (await fetch(MANIFEST)).json()) as unknown as {
    token: string
  }[]
  return deployments.at(-1)!.token as Address
}

/** What `address` holds of the sandbox's token on L1. */
export async function l1TokenBalance(address: string): Promise<bigint> {
  return createPublicClient({ chain: foundry, transport: http(L1_RPC) }).readContract({
    address: await sandboxToken(),
    abi: parseAbi(["function balanceOf(address owner) view returns (uint256)"]),
    functionName: "balanceOf",
    args: [address as Address],
  })
}

/** Sends `amount` of the sandbox's fee token to a deposit address on L1, for the relayer to sweep. */
export async function fundSipaAddress(address: string, amount: bigint) {
  const token = await sandboxToken()
  const wallet = createWalletClient({
    account: privateKeyToAccount(MINT_KEY as Hex),
    chain: foundry,
    transport: http(L1_RPC),
  })
  const hash = await wallet.writeContract({
    address: token,
    abi: parseAbi(["function mint(address to, uint256 amount)"]),
    functionName: "mint",
    args: [address as Address, amount],
  })
  const receipt = await createPublicClient({
    chain: foundry,
    transport: http(L1_RPC),
  }).waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`minting to ${address} reverted (${hash})`)
}

/**
 * Registers `handle` through the web wallet's claim link with a new passkey, funds its deposit
 * address with `deposit` and waits for the name to confirm. Returns the account's L2 address.
 */
export async function onboard(
  page: Page,
  handle: string,
  deposit: bigint = REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
): Promise<string> {
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 60_000 })
  await page.getByTestId("unlock-access").click()
  await expect(page.getByText(`@${handle}`, { exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByRole("button", { name: /^Deposit/ }).click()
  await continuePastPhoneSteps(page)
  await page.getByTestId("activation-deposit").click({ timeout: 180_000 })
  await expect
    .poll(async () => (await newestRegistration(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  await fundSipaAddress((await newestRegistration(page))!.sipaAddress, deposit)
  await expect(page.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: 180_000 })
  const { address } = JSON.parse((await walletKey(page, "webwallet.identity"))!) as {
    address: string
  }
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return identitySettled(page)
    }, CHAIN_POLL)
    .toBe(true)
  const consent = page.getByRole("heading", { name: "Help improve zk.money" })
  await expect(consent).toBeVisible({ timeout: FLOW_TIMEOUT })
  await page.getByRole("button", { name: "No thanks" }).click()
  await expect(consent).toBeHidden()
  return address
}
