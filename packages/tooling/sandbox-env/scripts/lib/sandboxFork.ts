/**
 * A sandbox whose L1 holds Ethereum mainnet's contracts runs on mainnet's DAI and Sky in place of the mocks: an L1
 * that forks mainnet, or one etched with the forge fork suites' recorded mainnet state. DAI and USDS gate
 * `mint(address,uint256)`, which is also the mocks' mint, behind `wards`, so a ward on each dev account and on a
 * deposit's own key keeps every funding path minting.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { REPO_ROOT } from "../sandboxPaths.js"

/** The tokens and the converter a Sky bridge runs on. */
export interface SkyContracts {
  dai: Address
  usds: Address
  sUsds: Address
  daiUsds: Address
}

const MAINNET_SKY: SkyContracts = {
  dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  usds: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
  sUsds: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD",
  daiUsds: "0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A",
}

/** What this module asks of the L1's client. */
interface L1 {
  getCode: (args: { address: Address }) => Promise<Hex | undefined>
  request: (args: never) => Promise<unknown>
}

/** The Sky feature's `variables` that name the contracts it binds, as oxide's deployment seed lists them. */
export const skyVariables = (sky: SkyContracts): Record<string, string> => ({
  skyDaiAddress: sky.dai.toLowerCase(),
  skyUsdsAddress: sky.usds.toLowerCase(),
  skyDaiUsdsAddress: sky.daiUsds.toLowerCase(),
})

/**
 * Mainnet's Sky when the L1 has all of it, which only a fork of mainnet does; undefined when it has none. An L1 with
 * part of it forked a block before Sky launched, and is refused.
 */
export async function readForkSky(client: Pick<L1, "getCode">): Promise<SkyContracts | undefined> {
  const names = Object.keys(MAINNET_SKY) as (keyof SkyContracts)[]
  const codes = await Promise.all(
    names.map((name) => client.getCode({ address: MAINNET_SKY[name] })),
  )
  const missing = names.filter((_, i) => !codes[i])
  if (missing.length === names.length) return undefined
  if (missing.length > 0) {
    throw new Error(
      `the L1 forks mainnet at a block where ${missing.join(", ")} has no code: ` +
        "SANDBOX_L1_FORK_BLOCK must be a block after Sky launched",
    )
  }
  return MAINNET_SKY
}

/** Lets each of `minters` mint `tokens`, whose first state variable is the `wards` mapping. */
async function ward(
  client: Pick<L1, "request">,
  tokens: readonly Address[],
  minters: readonly Address[],
): Promise<void> {
  for (const token of tokens) {
    for (const minter of minters) {
      const slot = keccak256(
        encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [minter, 0n]),
      )
      await client.request({
        method: "anvil_setStorageAt",
        params: [token, slot, `0x${"1".padStart(64, "0")}`],
      } as never)
    }
  }
}

const devAccounts = (): Address[] =>
  Array.from(
    { length: 10 },
    (_, addressIndex) => mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }).address,
  )

/** Lets each anvil dev account mint `tokens`. */
export const wardDevAccounts = (
  client: Pick<L1, "request">,
  tokens: readonly Address[],
): Promise<void> => ward(client, tokens, devAccounts())

/** Lets `minter` mint a fork's DAI and USDS. A plain L1's tokens mint for anyone. */
export async function wardOnFork(client: L1, minter: Address): Promise<void> {
  const sky = await readForkSky(client)
  if (sky) await ward(client, [sky.dai, sky.usds], [minter])
}

/** Where the forge fork suites keep the mainnet state they read, which `test/fork/repin.sh` records. */
const FORK_FIXTURES = resolve(REPO_ROOT, "packages/l1-contracts/solidity/test/fixtures/fork")

/** The fork suites' one allocs file: every account and slot their routes read at the pinned block. */
export function mainnetAllocsPath(): string {
  const files = readdirSync(FORK_FIXTURES).filter((f) => /^mainnet_\d+_allocs\.json$/.test(f))
  if (files.length !== 1)
    throw new Error(`${FORK_FIXTURES} holds ${files.length} mainnet allocs files, not one`)
  return join(FORK_FIXTURES, files[0]!)
}

interface Alloc {
  nonce: Hex
  balance: Hex
  code?: Hex
  storage?: Record<Hex, Hex>
}

/**
 * Writes the fork suites' mainnet state into an L1 that has none, so it runs mainnet's DAI, Sky, PSM, Uniswap and
 * WETH offline, as a fork at the pinned block would. A slot the suites never read stays empty. Returns the accounts
 * written.
 */
export async function etchMainnetAllocs(
  client: Pick<L1, "request">,
  path = mainnetAllocsPath(),
): Promise<number> {
  const allocs = JSON.parse(readFileSync(path, "utf8")) as Record<Address, Alloc>
  const dev = new Set(devAccounts().map((a) => a.toLowerCase()))
  const set = (method: string, params: unknown[]) => client.request({ method, params } as never)
  let etched = 0
  for (const [address, alloc] of Object.entries(allocs)) {
    const storage = Object.entries(alloc.storage ?? {})
    const blank = BigInt(alloc.balance) === 0n && BigInt(alloc.nonce) === 0n
    if (dev.has(address.toLowerCase()) || (!alloc.code && blank && storage.length === 0)) continue
    if (alloc.code) await set("anvil_setCode", [address, alloc.code])
    if (BigInt(alloc.balance) !== 0n) await set("anvil_setBalance", [address, alloc.balance])
    if (BigInt(alloc.nonce) !== 0n) await set("anvil_setNonce", [address, alloc.nonce])
    for (const [slot, value] of storage) await set("anvil_setStorageAt", [address, slot, value])
    etched++
  }
  return etched
}

const RAY = 10n ** 27n
/** sUSDS's slots: `chi` in the low 192 bits of 5 with `rho` above it, and `ssr` in 6. */
const SUSDS_CHI_RHO_SLOT = "0x5"
const SUSDS_SSR_SLOT = "0x6"

/** Prices mainnet sUSDS at one USDS a share and stops its yield, as the sandbox's mock sUSDS has it. */
export async function pinSUsdsAtPar(client: Pick<L1, "request">): Promise<void> {
  const head = (await client.request({
    method: "eth_getBlockByNumber",
    params: ["latest", false],
  } as never)) as { timestamp: Hex }
  const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`
  const set = (slot: string, value: bigint) =>
    client.request({
      method: "anvil_setStorageAt",
      params: [MAINNET_SKY.sUsds, slot, word(value)],
    } as never)
  await set(SUSDS_CHI_RHO_SLOT, (BigInt(head.timestamp) << 192n) | RAY)
  await set(SUSDS_SSR_SLOT, RAY)
}
