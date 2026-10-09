import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import { erc4626Abi, type Address, type PublicClient } from "viem"
import { SHARE, apyFromSsr } from "./savingsMath"
import type { SavingsPosition } from "./types"

type Reader = Pick<PublicClient, "readContract">

const ssrAbi = [
  {
    type: "function",
    name: "ssr",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const

/** What `shares` of the vault redeem for now. */
const readSharesValue = (client: Reader, vault: Address, shares: bigint): Promise<bigint> =>
  client.readContract({
    address: vault,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [shares],
  })

/** The sUSDS vault behind a Sky deployment's portal. */
export const readSavingsVault = (client: Reader, portal: Address): Promise<Address> =>
  client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "UNDERLYING",
  }) as Promise<Address>

/** The yearly rate shown off mainnet where the vault publishes none, so the rate surfaces can be tested. */
export const TEST_SAVINGS_APY = 0.045

/**
 * What `shares` of the vault are worth, the vault's share price, and the rate they grow at. A vault
 * with no `ssr` gives `TEST_SAVINGS_APY` on a chain other than mainnet and no rate on mainnet, so a
 * failed read never shows an invented rate there.
 */
export async function readSavingsPosition(
  client: Reader,
  vault: Address,
  shares: bigint,
  { l1ChainId, now = Date.now() }: { l1ChainId?: number; now?: number } = {},
): Promise<SavingsPosition> {
  const [value, sharePrice, ssr] = await Promise.all([
    readSharesValue(client, vault, shares),
    readSharesValue(client, vault, SHARE),
    client
      .readContract({ address: vault, abi: ssrAbi, functionName: "ssr" })
      .catch(() => undefined),
  ])
  const apy =
    ssr !== undefined
      ? apyFromSsr(ssr)
      : l1ChainId !== undefined && l1ChainId !== L1_CHAIN_ID.MAINNET
      ? TEST_SAVINGS_APY
      : undefined
  return { shares, value, sharePrice, ...(apy === undefined ? {} : { apy }), readAt: now }
}

/** Whether any of `portals` is frozen: it takes no deposit, and releases only burns from before its freeze. */
export async function readPortalsFrozen(
  client: Pick<Reader, "readContract">,
  portals: Address[],
): Promise<boolean> {
  const frozen = await Promise.all(
    portals.map((address) =>
      client.readContract({ address, abi: OxidePortalAbi, functionName: "$frozen" }),
    ),
  )
  return frozen.some(Boolean)
}
