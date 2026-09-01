import { execFileSync } from "node:child_process"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT } from "./helpers"

/**
 * Intent-flow walks (docs/proposals/sipa-intents.md): every intent shares one shape — derive an
 * address bound to the intent, fund it, the relayer sweeps and executes, the recipient wallet
 * rediscovers through the generic note. One runner drives that shape per intent.
 *
 * Heavier than the default suite (live sandbox + relayer + L1 mint), so the whole file is opt-in:
 *   INTENT_E2E=1 pnpm exec playwright test intents
 */
const LIVE = Boolean(process.env.INTENT_E2E)
const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
const L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
// The sandbox fee token's mint owner (the oxide deployer): anvil #0. `mint` is owner-gated.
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

async function manifestToken(): Promise<string> {
  return (await manifestShared()).token
}

function readUint(address: string, fn: string): bigint {
  const out = execFileSync("cast", ["call", address, `${fn}()(uint256)`, "--rpc-url", L1_RPC], {
    encoding: "utf8",
  })
  // cast annotates decimals ("10000000000000000000 [1e19]"); the first word is the value.
  return BigInt(out.trim().split(/\s+/)[0]!)
}

/**
 * What a terms-less registration must cover, read from the deployment rather than hardcoded — the
 * immutables live on the RegistrationController when the pin carries one, else on the registry.
 */
async function registrationTotal(): Promise<bigint> {
  const shared = await manifestShared()
  const source = shared.registrationController ?? shared.accountRegistry
  return readUint(source, "REGISTRATION_MIN") + readUint(source, "REGISTRATION_FEE")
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

const bodyText = async (page: Page) => (await page.locator("body").innerText()).replace(/\s+/g, " ")

/** Walk the claim wizard to the revealed deposit address; returns it. */
async function claimToAddress(page: Page, tag: string): Promise<string> {
  await page.goto(`/claim/${tag}`, { waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: "No thanks" }).click({ timeout: 60_000 })
  await page.getByTestId("unlock-access").click({ timeout: 30_000 })
  await page.getByRole("button", { name: /^Deposit/ }).click({ timeout: 30_000 })
  await expect
    .poll(async () => (await bodyText(page)).match(/0x[0-9a-fA-F]{40}/)?.[0] ?? "", {
      timeout: 180_000,
    })
    .toMatch(/^0x/)
  return (await bodyText(page)).match(/0x[0-9a-fA-F]{40}/)![0]
}

test.describe("registration intent — fund, sweep, rediscover, claim", () => {
  test.skip(!LIVE, "opt-in: needs the live sandbox stack (INTENT_E2E=1)")
  test.setTimeout(FLOW_TIMEOUT)

  test("a funded registration lands as a claimed balance with the tag registered", async ({
    context,
    page,
  }) => {
    await addVirtualAuthenticator(context, page)
    const tag = `it${Date.now().toString(36)}`
    const address = await claimToAddress(page, tag)

    mint(await manifestToken(), address, await registrationTotal())

    // Instant access on the covered quote, then the sweep credits through note discovery. The wait
    // covers one relayer deposit-poll cycle — OXIDE_RELAYER_DEPOSIT_POLL_INTERVAL_MS, pinned by
    // start-servers-sandbox.sh rather than left on the upstream default.
    await page.getByRole("button", { name: /^Next/ }).first().click({ timeout: 180_000 })
    await page.getByRole("button", { name: /^Next/ }).first().click({ timeout: 30_000 })
    await page.getByRole("button", { name: /Let's go!/ }).click({ timeout: 30_000 })
    await page.getByText("Balance", { exact: true }).waitFor({ timeout: 180_000 })

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            // WebStorageAdapter scopes non-global keys as `obsidion.<storageId>.<key>`; the
            // unscoped key never exists for an entered account, so it always reads "absent".
            const id = localStorage.getItem("webwallet.storageId")
            const raw =
              (id && localStorage.getItem(`obsidion.${id}.@obsidion/sipa-deposits/records`)) || "{}"
            const first = Object.values(JSON.parse(raw))[0] as { phase?: string } | undefined
            return first?.phase ?? "absent"
          }),
        { timeout: 180_000, intervals: [10_000] },
      )
      .toBe("claimed")
    expect(await bodyText(page)).toContain(`@${tag}`)
  })
})

test.describe("deposit intent — note-driven discovery", () => {
  // Phase 2 (sipa-intents.md L2): the plain deposit becomes the deposit intent — recipient inside
  // intentData, no recipient word in CREATE2, discovery through the same generic note. This walk
  // arms when the shared-lib deriver + broadcast_sipa(recipient, sipa_fields, intent_payload) land.
  test.fixme(true, "awaits the intent-stack deploy and the shared-lib deriver")

  test("a third-party deposit to an intent address is rediscovered from the note alone", () => {
    // fund(deriveDepositIntentAddress(recipient)) → relayer sweeps via DepositSIPA._execute →
    // recipient wallet pages the note, recombines intentHash, derives the address, claims.
  })
})
