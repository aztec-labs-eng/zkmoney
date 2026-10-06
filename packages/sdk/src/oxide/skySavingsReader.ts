import { OxidePortalAbi, SkyEscrowFactoryAbi } from "@oxide/l1-contracts"
import { erc20Abi, erc4626Abi, parseAbi, type Address, type PublicClient } from "viem"

const rateAbi = parseAbi(["function ssr() view returns (uint256)"])
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export interface SkySavingsBinding {
  factory: Address
  mainPortal: Address
  savingsPortal: Address
  dai: Address
  sharesToken: Address
}

/** Validate both portal bindings on chain, including the Sky portal's underlying share token. */
export async function readSkySavingsBinding(
  client: PublicClient,
  target: { factory: Address; mainPortal: Address; savingsPortal: Address; chainId: number },
): Promise<SkySavingsBinding> {
  if ((await client.getChainId()) !== target.chainId)
    throw new Error("Savings RPC is on the wrong chain")
  const blockNumber = await client.getBlockNumber()
  const read = (functionName: "DAI" | "DAI_PORTAL" | "SUSDS" | "SUSDS_PORTAL") =>
    client.readContract({
      address: target.factory,
      abi: SkyEscrowFactoryAbi,
      functionName,
      blockNumber,
    })
  const [dai, mainPortal, sharesToken, savingsPortal, mainUnderlying, savingsUnderlying] =
    await Promise.all([
      read("DAI"),
      read("DAI_PORTAL"),
      read("SUSDS"),
      read("SUSDS_PORTAL"),
      client.readContract({
        address: target.mainPortal,
        abi: OxidePortalAbi,
        functionName: "UNDERLYING",
        blockNumber,
      }),
      client.readContract({
        address: target.savingsPortal,
        abi: OxidePortalAbi,
        functionName: "UNDERLYING",
        blockNumber,
      }),
    ])
  if (
    !same(mainPortal, target.mainPortal) ||
    !same(savingsPortal, target.savingsPortal) ||
    !same(dai, mainUnderlying) ||
    !same(sharesToken, savingsUnderlying)
  )
    throw new Error("Savings escrow factory does not connect the selected Main and Savings assets")
  const decimals = await Promise.all(
    [dai, sharesToken].map((address) =>
      client.readContract({ address, abi: erc20Abi, functionName: "decimals", blockNumber }),
    ),
  )
  if (decimals.some((value) => value !== 18))
    throw new Error("Savings requires 18-decimal DAI and shares")
  return { factory: target.factory, mainPortal, savingsPortal, dai, sharesToken }
}

/** Values at one L1 block. A missing rate remains unknown, including on mock Sky deployments. */
export async function readSkySavingsValue(
  client: PublicClient,
  sharesToken: Address,
  sharesAtomic: bigint,
): Promise<{
  valueAtomic: bigint
  sharePriceAtomic: bigint
  ssrRay?: bigint
  blockNumber: bigint
}> {
  if (sharesAtomic < 0n) throw new RangeError("Savings shares cannot be negative")
  const blockNumber = await client.getBlockNumber()
  const [valueAtomic, sharePriceAtomic, ssrRay] = await Promise.all([
    client.readContract({
      address: sharesToken,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [sharesAtomic],
      blockNumber,
    }),
    client.readContract({
      address: sharesToken,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [10n ** 18n],
      blockNumber,
    }),
    client
      .readContract({ address: sharesToken, abi: rateAbi, functionName: "ssr", blockNumber })
      .catch(() => undefined),
  ])
  if (sharePriceAtomic <= 0n) throw new Error("Savings share price is invalid")
  return { valueAtomic, sharePriceAtomic, ssrRay, blockNumber }
}
