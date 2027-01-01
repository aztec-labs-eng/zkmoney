/**
 * L1 side of the e2e: the sandbox fee token, the deposit rails that fund a wallet, and the reads
 * that prove funds actually moved.
 *
 * Everything goes through `cast` against the sandbox anvil, using the token's mint owner (the oxide
 * deployer: anvil #0 — `mint` is owner-gated). Addresses come from the manifest the config-service
 * serves, never from a constant that can drift from the deployment under test.
 */
import { oxideManifestEntries } from "@obsidion/core/oxide"
import { execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Locator, Page } from "@playwright/test"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { writeWalletKey } from "./browser"

const manifestUrl = () =>
  process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
/** Rebound per test by {@link bindL1Env}: a per-test world (support/test.ts) sets the env after this module loads. */
export let L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
const MINT_KEY =
  process.env.E2E_MINT_KEY ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

const SANDBOX_ENV_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tooling/sandbox-env",
)

/** anvil #9 — never a deployer or relayer key, so a withdrawal to it is unambiguous. */
export let L1_RECIPIENT =
  process.env.E2E_L1_RECIPIENT ?? "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"

/** Re-reads the L1 endpoint and recipient from the env (importers see the new values: ESM live bindings). */
export function bindL1Env(): void {
  L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
  L1_RECIPIENT = process.env.E2E_L1_RECIPIENT ?? "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"
}

export interface ManifestDeployment {
  portal: string
  token: string
  registrationController?: string
  /** Every protocol fee goes to `jar`. */
  fees: { jar: string }
}

/** The pinned sandbox deployment: `OXIDE_PORTAL` when set, else the newest entry the launcher wrote. */
export async function pinnedDeployment(): Promise<ManifestDeployment> {
  const deployments = oxideManifestEntries(
    await (await fetch(manifestUrl())).json(),
  ) as unknown as ManifestDeployment[]
  const pin = process.env.OXIDE_PORTAL?.toLowerCase()
  const entry = pin ? deployments.find((d) => d.portal.toLowerCase() === pin) : deployments.at(-1)
  if (!entry) throw new Error(`no sandbox deployment ${pin ?? "(newest)"} in ${manifestUrl()}`)
  return entry
}

/** The local network publishes blocks from the mint key's account, so a mint can lose its nonce. */
const NONCE_RACE = /nonce too low/i
const SEND_ATTEMPTS = 5

const l1Client = () =>
  createPublicClient({ chain: foundry, transport: http(L1_RPC), pollingInterval: 50 })

/** A uint-returning view, by its `cast`-style signature (`name(types)(uint256)`). */
async function readUint(address: string, sig: string, args: string[] = []): Promise<bigint> {
  const [, name, params] = /^(\w+)\(([^)]*)\)/.exec(sig)!
  return (await l1Client().readContract({
    address: address as Address,
    abi: parseAbi([`function ${name}(${params}) view returns (uint256)`]),
    functionName: name!,
    args,
  } as never)) as bigint
}

export async function erc20Balance(holder: string): Promise<bigint> {
  return readUint((await pinnedDeployment()).token, "balanceOf(address)(uint256)", [holder])
}

/** What L1 transaction `hash` moved of the fee token out of `payer`, by lowercase receiver. */
export async function feeTokenPaid(hash: string, payer: string): Promise<Record<string, bigint>> {
  const token = (await pinnedDeployment()).token as Address
  const { logs } = await l1Client().getTransactionReceipt({ hash: hash as Hex })
  const paid: Record<string, bigint> = {}
  for (const { address, args } of parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs })) {
    if (!isAddressEqual(address, token) || !isAddressEqual(args.from, payer as Address)) continue
    const to = args.to.toLowerCase()
    paid[to] = (paid[to] ?? 0n) + args.value
  }
  return paid
}

/**
 * Mint the sandbox fee token to `to`, failing loudly if the receipt says it reverted. Mint is
 * owner-gated, so this runs as the oxide deployer, and the chain id goes in the message — a mint
 * against a shadow chain otherwise starves every downstream stage with no evidence.
 */
async function mintToken(token: string, to: string, amount: bigint): Promise<void> {
  const wallet = createWalletClient({
    account: privateKeyToAccount(MINT_KEY as Hex),
    chain: foundry,
    transport: http(L1_RPC),
  })
  for (let attempt = 1; ; attempt++) {
    try {
      const hash = await wallet.writeContract({
        address: token as Address,
        abi: parseAbi(["function mint(address to, uint256 amount)"]),
        functionName: "mint",
        args: [to as Address, amount],
      })
      const receipt = await l1Client().waitForTransactionReceipt({ hash })
      console.log(`[fund] token=${token} to=${to} amount=${amount} tx=${hash}`)
      if (receipt.status !== "success") {
        throw new Error(
          `mint(${to}, ${amount}) on ${token} reverted (${hash}) — ` +
            `${L1_RPC}, chain ${await l1Client().getChainId()}`,
        )
      }
      return
    } catch (e) {
      if (attempt >= SEND_ATTEMPTS || !NONCE_RACE.test((e as Error).message)) throw e
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

/** What to send a registration SIPA: the deposit the wallet asks for, which the deployment's own
 *  floor must sit under. A controller-less deployment has no floor to read, and the same asked
 *  total still funds it. */
async function registrationTotal(deployment: ManifestDeployment): Promise<bigint> {
  const controller = deployment.registrationController
  const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.standard
  if (controller) {
    const floor = registrationFloor({
      min: await readUint(controller, "REGISTRATION_MIN()(uint256)"),
      fee: await readUint(controller, "REGISTRATION_FEE()(uint256)"),
    })
    if (floor > ask)
      throw new Error(
        `this deployment's registration floor (${floor}) exceeds the deposit the wallet asks for (${ask})`,
      )
  }
  return ask
}

/** Fund `depositAddress` with exactly the registration total on the sandbox L1. Verifies the
 *  balance actually landed on the chain the rail reads — a mint that silently reverts or hits a
 *  shadow chain otherwise starves every downstream stage with no evidence. */
export async function fundRegistrationDeposit(depositAddress: string): Promise<void> {
  await fundSipaAddress(depositAddress, await registrationTotal(await pinnedDeployment()))
}

/**
 * The least this deployment takes for a registration on `terms` — the signed schedule the wallet
 * stored, not the controller's immutables, since a signed schedule outranks them.
 */
export function signedRegistrationFloor(terms: { fee: string; minDeposit: string }): bigint {
  return registrationFloor({ min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) })
}

/** Send `amount` of the fee token to a SIPA deposit address, whose sweep the wallet requests. */
export async function fundSipaAddress(depositAddress: string, amount: bigint): Promise<void> {
  if (sharedStack()) {
    await fixtureRequest("sipa", { to: depositAddress, amount: amount.toString() })
    return
  }
  await mintToken((await pinnedDeployment()).token, depositAddress, amount)
}

/**
 * Give an onboarded account a spendable L2 balance over the bridge's stored-unclaimed-deposit rail:
 * an L1 portal deposit addressed to the account, whose STORE PARAMS go into wallet storage, where
 * the gateway redeems them (a free utility sim) and the next spend claims them lazily in-tx.
 *
 * The SIPA rail (`fundSipaAddress` against a deposit address the wallet generated) is the other way
 * in, and the one a user takes; this one needs no relayer sweep, so specs that are not testing the
 * deposit rail use it to get to a funded wallet fast.
 */
export async function fundWalletBalance(page: Page, l2Address: string, amount: bigint) {
  if (sharedStack()) {
    const params = await fixtureRequest("deposit", { to: l2Address, amount: amount.toString() })
    await writeWalletKey(page, "webwallet.pendingDeposits", JSON.stringify([params]))
    return
  }
  const out = execSync(`pnpm exec tsx scripts/fundSandboxOxideDeposit.ts ${l2Address} ${amount}`, {
    cwd: SANDBOX_ENV_DIR,
    stdio: "pipe",
    timeout: 400_000,
  }).toString()
  const params = out.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!params) throw new Error(`funding script produced no DEPOSIT_PARAMS:\n${out.slice(-800)}`)
  await writeWalletKey(page, "webwallet.pendingDeposits", JSON.stringify([JSON.parse(params[1]!)]))
}

/** Anvil dev account 7: no sandbox service sends from it. */
export const L1_WALLET = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"

/** An injected L1 wallet that forwards to anvil, which signs for {@link L1_WALLET}. */
export async function injectWallet(page: Page) {
  await page.addInitScript(
    ({ rpc, account }) => {
      const send = async (method: string, params: unknown[] = []) => {
        const res = await fetch(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
        })
        const body = await res.json()
        if (body.error) throw Object.assign(new Error(body.error.message), body.error)
        return body.result
      }
      // RainbowKit lists only its configured wallets; an injected provider flagged as Rabby is one.
      const provider = {
        isRabby: true,
        on: () => provider,
        removeListener: () => provider,
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          switch (method) {
            case "eth_requestAccounts":
            case "eth_accounts":
              return [account]
            case "wallet_requestPermissions":
            case "wallet_getPermissions":
              return [{ parentCapability: "eth_accounts" }]
            case "wallet_switchEthereumChain":
              return null
            case "eth_sendTransaction": {
              const [tx] = params as [Record<string, unknown>]
              return send(method, [{ ...tx, from: account }])
            }
            default:
              return send(method, params)
          }
        },
      }
      Object.defineProperty(window, "ethereum", { value: provider, configurable: true })
    },
    { rpc: L1_RPC, account: L1_WALLET },
  )
}

/** Connects {@link injectWallet}'s wallet from `sheet`, when the sheet asks for one. */
export async function connectInjectedWallet(page: Page, sheet: Locator) {
  const connect = sheet.getByRole("button", { name: /^Connect (your )?wallet/ })
  if (await connect.isVisible().catch(() => false)) {
    await connect.click()
    await page.getByRole("button", { name: "Rabby Wallet" }).first().click()
  }
}
