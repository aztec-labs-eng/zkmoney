/**
 * A sandbox whose L1 forks Ethereum mainnet takes mainnet DAI as its fee token. DAI's ward-gated
 * `mint(address,uint256)` is the sandbox token's, so a ward lets every funding path mint it.
 */
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { encodeAbiParameters, keccak256, type Address, type PublicClient } from "viem"
import { mnemonicToAccount } from "viem/accounts"

export const MAINNET_DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address

/** DAI's `wards` mapping. */
const WARDS_SLOT = 0n

type Anvil = Pick<PublicClient, "getCode" | "request">

/** Mainnet DAI when the L1 forks mainnet, undefined on a plain anvil. */
export async function forkedMainnetDai(client: Anvil): Promise<Address | undefined> {
  const code = await client.getCode({ address: MAINNET_DAI })
  return code && code !== "0x" ? MAINNET_DAI : undefined
}

/** Lets each of `minters` mint mainnet DAI on the fork. */
export async function wardMainnetDai(client: Anvil, minters: readonly Address[]): Promise<void> {
  for (const minter of minters) {
    const slot = keccak256(
      encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [minter, WARDS_SLOT]),
    )
    await client.request({
      method: "anvil_setStorageAt" as never,
      params: [MAINNET_DAI, slot, `0x${"1".padStart(64, "0")}`] as never,
    })
  }
}

/** The anvil dev accounts, which every sandbox funding path mints from. */
export const devAccounts = (): Address[] =>
  Array.from(
    { length: 10 },
    (_, addressIndex) => mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex }).address,
  )
