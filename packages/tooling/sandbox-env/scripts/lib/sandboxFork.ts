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

const MAINNET_SKY: SkyContracts = {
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

/**
 * Mainnet's Sky when the L1 has all of it, which only a fork of mainnet does; undefined when it has none. An L1 with
 * part of it forked a block before Sky launched, and is refused.
 */
export async function readForkSky(client: {
  getCode: (args: { address: Address }) => Promise<Hex | undefined>
}): Promise<SkyContracts | undefined> {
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

/** Lets each anvil dev account mint `tokens`, whose first state variable is the `wards` mapping. */
export async function wardDevAccounts(
  client: { request: (args: never) => Promise<unknown> },
  tokens: readonly Address[],
): Promise<void> {
  const minters = Array.from(
    { length: 10 },
    (_, addressIndex) => mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }).address,
  )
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
