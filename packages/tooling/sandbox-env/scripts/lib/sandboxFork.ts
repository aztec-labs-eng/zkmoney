/**
 * A sandbox whose L1 forks Ethereum mainnet runs on mainnet's DAI and Sky in place of the mocks. DAI and USDS gate
 * `mint(address,uint256)`, which is also the mocks' mint, behind `wards`, so a ward on each dev account keeps every
 * funding path minting.
 */
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem"
import { mnemonicToAccount } from "viem/accounts"

/** The tokens and the converter a Sky bridge runs on. */
export interface SkyContracts {
  dai: Address
  usds: Address
  sUsds: Address
  daiUsds: Address
}

export const MAINNET_SKY: SkyContracts = {
  dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  usds: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
  sUsds: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD",
  daiUsds: "0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A",
}

/** The Sky feature's `variables` that name the contracts it binds, as oxide's deployment seed lists them. */
export const skyVariables = (sky: SkyContracts): Record<string, string> => ({
  skyDaiAddress: sky.dai.toLowerCase(),
  skyUsdsAddress: sky.usds.toLowerCase(),
  skyDaiUsdsAddress: sky.daiUsds.toLowerCase(),
})

/** What the L1 says of itself: the block it forked at, and which of `MAINNET_SKY` has code. */
export interface ForkProbe {
  forkBlock: number | undefined
  deployed: Record<keyof SkyContracts, boolean>
}

/**
 * Mainnet's Sky on a fork, undefined on a plain anvil. A fork missing one of the contracts is refused: it forked
 * another chain, or a block before Sky launched.
 */
export function forkSky(probe: ForkProbe): SkyContracts | undefined {
  if (probe.forkBlock === undefined) return undefined
  const missing = (Object.keys(MAINNET_SKY) as (keyof SkyContracts)[]).filter(
    (name) => !probe.deployed[name],
  )
  if (missing.length > 0) {
    throw new Error(
      `the L1 forks block ${probe.forkBlock}, where mainnet's ${missing.join(", ")} has no code: ` +
        "SANDBOX_L1_FORK_URL must be Ethereum mainnet and SANDBOX_L1_FORK_BLOCK a block after Sky launched",
    )
  }
  return MAINNET_SKY
}

interface Anvil {
  request: (args: never) => Promise<unknown>
  getCode: (args: { address: Address }) => Promise<Hex | undefined>
}

const rpc = (client: Anvil, method: string, params: unknown[]): Promise<unknown> =>
  client.request({ method, params } as never)

export async function readForkSky(client: Anvil): Promise<SkyContracts | undefined> {
  const info = (await rpc(client, "anvil_nodeInfo", [])) as {
    forkConfig?: { forkUrl?: string | null; forkBlockNumber?: number | null }
  }
  const forked = typeof info.forkConfig?.forkUrl === "string"
  const names = Object.keys(MAINNET_SKY) as (keyof SkyContracts)[]
  const codes = await Promise.all(
    names.map((name) => client.getCode({ address: MAINNET_SKY[name] })),
  )
  return forkSky({
    forkBlock: forked ? info.forkConfig?.forkBlockNumber ?? 0 : undefined,
    deployed: Object.fromEntries(
      names.map((name, i) => [name, !!codes[i] && codes[i] !== "0x"]),
    ) as ForkProbe["deployed"],
  })
}

/** The slot of `wards[minter]` in DAI and in USDS, whose first state variable is the mapping. */
export const wardSlot = (minter: Address): Hex =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [minter, 0n]))

/** The anvil dev accounts, which every sandbox funding path mints from. */
export const devAccounts = (): Address[] =>
  Array.from(
    { length: 10 },
    (_, addressIndex) => mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }).address,
  )

/** Lets each dev account mint `tokens` on the fork. */
export async function wardDevAccounts(client: Anvil, tokens: readonly Address[]): Promise<void> {
  for (const token of tokens) {
    for (const minter of devAccounts()) {
      await rpc(client, "anvil_setStorageAt", [
        token,
        wardSlot(minter),
        `0x${"1".padStart(64, "0")}`,
      ])
    }
  }
}
