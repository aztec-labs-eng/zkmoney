/**
 * A sandbox whose L1 forks Ethereum mainnet takes mainnet DAI as its fee token and mainnet Sky as its savings. DAI's
 * and USDS's ward-gated `mint(address,uint256)` is the sandbox tokens', so a ward lets every funding path mint them.
 */
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { encodeAbiParameters, keccak256 } from "viem"
import type { Address, PublicClient } from "viem"
import { mnemonicToAccount } from "viem/accounts"

export const MAINNET_SKY = {
  dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  usds: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
  sUsds: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD",
  daiUsds: "0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A",
} as const satisfies Record<string, Address>

/** Mainnet's Uniswap UniversalRouter, which the multi_step feature's Uniswap v3 adapter swaps through. */
export const MAINNET_UNISWAP_ROUTER: Address = "0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af"

export const MAINNET_WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"

/** DAI's and USDS's `wards` mapping. */
const WARDS_SLOT = 0n

type Anvil = Pick<PublicClient, "getCode" | "request">

export async function onMainnetFork(client: Anvil): Promise<boolean> {
  const code = await client.getCode({ address: MAINNET_SKY.dai })
  return !!code && code !== "0x"
}

/** Lets each of `minters` mint mainnet DAI and USDS on the fork. */
export async function wardMainnetTokens(client: Anvil, minters: readonly Address[]): Promise<void> {
  for (const token of [MAINNET_SKY.dai, MAINNET_SKY.usds]) {
    for (const minter of minters) {
      const slot = keccak256(
        encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [minter, WARDS_SLOT]),
      )
      await client.request({
        method: "anvil_setStorageAt" as never,
        params: [token, slot, `0x${"1".padStart(64, "0")}`] as never,
      })
    }
  }
}

/** The anvil dev accounts, which every sandbox funding path mints from. */
export const devAccounts = (): Address[] =>
  Array.from(
    { length: 10 },
    (_, addressIndex) => mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }).address,
  )
