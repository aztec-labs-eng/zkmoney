/**
 * L1 side of the e2e: the sandbox fee token, the deposit rails that fund a wallet, and the reads
 * that prove money actually moved.
 *
 * Everything goes through `cast` against the sandbox anvil, using the token's mint owner (the oxide
 * deployer: anvil #0 — `mint` is owner-gated). Addresses come from the manifest the config-service
 * serves, never from a constant that can drift from the deployment under test.
 */
import { execFileSync, execSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Page } from "@playwright/test"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"
import { walletKey } from "./browser"

const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
export const L1_RPC = process.env.E2E_L1_RPC ?? "http://localhost:8545"
const MINT_KEY =
  process.env.E2E_MINT_KEY ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

const SANDBOX_ENV_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tooling/sandbox-env",
)

/** anvil #9 — never a deployer or relayer key, so a withdrawal to it is unambiguous. */
export const L1_RECIPIENT =
  process.env.E2E_L1_RECIPIENT ?? "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"

export interface ManifestDeployment {
  portal: string
  token: string
  registrationController?: string
  swapEscrowFactory?: string
}

/** The pinned sandbox deployment: `OXIDE_PORTAL` when set, else the newest entry the launcher wrote. */
export async function pinnedDeployment(): Promise<ManifestDeployment> {
  const { deployments } = (await (await fetch(MANIFEST_URL)).json()) as {
    deployments: ManifestDeployment[]
  }
  const pin = process.env.OXIDE_PORTAL?.toLowerCase()
  const entry = pin ? deployments.find((d) => d.portal.toLowerCase() === pin) : deployments.at(-1)
  if (!entry) throw new Error(`no sandbox deployment ${pin ?? "(newest)"} in ${MANIFEST_URL}`)
  return entry
}

/**
 * The mint key is also the sandbox relayer's sweep EOA, and the relayer sweeps every SIPA the
 * browsers broadcast — a send that picks its nonce while a sweep is in flight loses. Only this
 * side can yield, so a `send` retries on that collision.
 */
const NONCE_RACE = /nonce too low/i
const SEND_ATTEMPTS = 5

function cast(args: string[]): string {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("cast", [...args, "--rpc-url", L1_RPC], { encoding: "utf8" }).trim()
    } catch (e) {
      const err = e as { stderr?: string; message: string }
      if (
        args[0] !== "send" ||
        attempt >= SEND_ATTEMPTS ||
        !NONCE_RACE.test(err.stderr ?? err.message)
      ) {
        throw e
      }
      execSync("sleep 1")
    }
  }
}

/** `cast` annotates decimals ("10000000000000000000 [1e19]"); the first word is the value. */
function castUint(address: string, sig: string, args: string[] = []): bigint {
  return BigInt(cast(["call", address, sig, ...args]).split(/\s+/)[0]!)
}

/** `OxidePortal.FPC_FUNDING_CUT` on the pinned deployment — the other half of the deposit floor. */
export async function portalFundingCut(): Promise<bigint> {
  return castUint((await pinnedDeployment()).portal, "FPC_FUNDING_CUT()(uint256)")
}

export async function erc20Balance(holder: string): Promise<bigint> {
  return castUint((await pinnedDeployment()).token, "balanceOf(address)(uint256)", [holder])
}

/**
 * Mint the sandbox fee token to `to`, failing loudly if the transfer did not actually happen.
 *
 * The receipt is what is checked, not the resulting balance: the relayer sweeps a funded SIPA
 * within its poll cycle and can empty the address before a follow-up `balanceOf` is even sent, so
 * reading zero back proves nothing either way. Mint is owner-gated, so this runs as the oxide
 * deployer, and the chain id goes in the message — a mint against a shadow chain otherwise starves
 * every downstream stage with no evidence.
 */
function mintToken(token: string, to: string, amount: bigint): void {
  const output = cast([
    "send",
    token,
    "mint(address,uint256)",
    to,
    amount.toString(),
    "--private-key",
    MINT_KEY,
    "--json",
  ])
  const receipt = castReceipt(output)
  console.log(`[fund] token=${token} to=${to} amount=${amount} tx=${receipt.transactionHash}`)
  if (BigInt(receipt.status) !== 1n) {
    throw new Error(
      `mint(${to}, ${amount}) on ${token} reverted (${receipt.transactionHash}) — ` +
        `${L1_RPC}, chain ${cast(["chain-id"])}`,
    )
  }
}

interface CastReceipt {
  status: string
  transactionHash: string
}

/** The receipt out of `cast send --json`, which under load also prints lines that are not it. */
function castReceipt(output: string): CastReceipt {
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const parsed = JSON.parse(line) as Partial<CastReceipt>
      if (parsed.status && parsed.transactionHash) return parsed as CastReceipt
    } catch {
      // not the receipt line
    }
  }
  throw new Error(`cast send printed no receipt:\n${output.slice(0, 800)}`)
}

/** What to send a registration SIPA: the deposit the wallet asks for, which the deployment's own
 *  floor must sit under. A controller-less deployment has no floor to read, and the same asked
 *  total still funds it. */
async function registrationTotal(deployment: ManifestDeployment): Promise<bigint> {
  const controller = deployment.registrationController
  const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.standard
  if (controller) {
    const floor = registrationFloor(
      {
        min: castUint(controller, "REGISTRATION_MIN()(uint256)"),
        fee: castUint(controller, "REGISTRATION_FEE()(uint256)"),
      },
      castUint(deployment.portal, "FPC_FUNDING_CUT()(uint256)"),
    )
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
export async function signedRegistrationFloor(terms: {
  fee: string
  minDeposit: string
}): Promise<bigint> {
  return registrationFloor(
    { min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) },
    await portalFundingCut(),
  )
}

/** Send `amount` of the fee token to a SIPA deposit address, for the relayer to sweep. */
export async function fundSipaAddress(depositAddress: string, amount: bigint): Promise<void> {
  if (sharedStack()) {
    await fixtureRequest("sipa", { to: depositAddress, amount: amount.toString() })
    return
  }
  mintToken((await pinnedDeployment()).token, depositAddress, amount)
}

/**
 * Give an onboarded account a spendable L2 balance over the bridge's stored-unclaimed-deposit rail:
 * an L1 portal deposit addressed to the account, whose STORE PARAMS go into `localStorage`, where
 * the gateway redeems them (a free utility sim) and the next spend claims them lazily in-tx.
 *
 * The SIPA rail (`fundSipaAddress` against a deposit address the wallet generated) is the other way
 * in, and the one a user takes; this one needs no relayer sweep, so specs that are not testing the
 * deposit rail use it to get to a funded wallet fast.
 */
export async function fundWalletBalance(page: Page, l2Address: string, amount: bigint) {
  if (sharedStack()) {
    const params = await fixtureRequest("deposit", { to: l2Address, amount: amount.toString() })
    await page.evaluate(
      ({ key, p }) => localStorage.setItem(key, JSON.stringify([p])),
      { key: await walletKey("webwallet.pendingDeposits"), p: params },
    )
    return
  }
  const out = execSync(`pnpm exec tsx scripts/fundSandboxOxideDeposit.ts ${l2Address} ${amount}`, {
    cwd: SANDBOX_ENV_DIR,
    stdio: "pipe",
    timeout: 400_000,
  }).toString()
  const params = out.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!params) throw new Error(`funding script produced no DEPOSIT_PARAMS:\n${out.slice(-800)}`)
  await page.evaluate(
    ({ key, p }) => localStorage.setItem(key, JSON.stringify([p])),
    { key: await walletKey("webwallet.pendingDeposits"), p: JSON.parse(params[1]!) },
  )
}
