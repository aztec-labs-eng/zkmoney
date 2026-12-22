import { erc20Abi, formatUnits, parseUnits, type Address } from "viem"
import { isNativeEth } from "../../oxide/sipaFunding"
import { l1PublicClient, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import { tokenMetadata } from "./depositTokens"

export type L1TokenBalance = {
  raw: bigint
  value: number
  display: string
  symbol: string
  decimals: number
}

export function amountExceedsBalance(amountDisplay: string, balance: L1TokenBalance): boolean {
  try {
    return parseUnits(amountDisplay.trim(), balance.decimals) > balance.raw
  } catch {
    return false
  }
}

export async function readL1DepositTokenBalance(
  account: Address,
  token: Address | undefined,
  {
    config,
    chain,
  }: {
    config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
    chain: Pick<
      PageChainCore,
      "oxideTuple" | "oxideDeployment" | "deploymentTable" | "tokenMetadata"
    >
  },
): Promise<L1TokenBalance> {
  const client = l1PublicClient(config)
  if (token && isNativeEth(token)) {
    const { symbol, decimals } = config.l1Chain.nativeCurrency
    return l1TokenBalance(await client.getBalance({ address: account }), decimals, symbol)
  }
  token ??= requireTupleField(await chain.oxideTuple.read(), "token") as Address
  const [raw, { decimals, symbol }] = await Promise.all([
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account],
    }),
    tokenMetadata({ chain }, token),
  ])
  return l1TokenBalance(raw, decimals, symbol)
}

export function l1TokenBalance(raw: bigint, decimals: number, symbol: string): L1TokenBalance {
  const formatted = formatUnits(raw, decimals)
  return {
    raw,
    value: Number(formatted),
    display: `${formatted} ${symbol}`,
    symbol,
    decimals,
  }
}
