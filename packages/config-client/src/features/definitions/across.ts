import { z } from "zod"
import { assetSymbol, httpUrl, l1Address, nonEmpty, tokenLabel } from "../../fields.js"
import {
  defineFeature,
  type FeatureContext,
  type FeatureEntry,
  type FeatureIssue,
} from "../define.js"

type Erc20Token = { symbol: string; label?: string; address: string; comingSoon?: true }
type NativeToken = { symbol: string; label?: string; native: true; comingSoon?: true }

const inToken = z
  .strictObject({
    symbol: assetSymbol,
    label: tokenLabel.optional(),
    address: l1Address.optional(),
    native: z.literal(true).optional(),
    comingSoon: z.literal(true).optional(),
  })
  .refine((t) => (t.address === undefined) !== (t.native === undefined), {
    message: "names exactly one of address and native",
  })
  .transform((t) => t as Erc20Token | NativeToken)

export const ACROSS_OUT_SYMBOLS = ["USDC", "USDT"] as const

const outToken = z.strictObject({
  symbol: z.enum(ACROSS_OUT_SYMBOLS),
  label: tokenLabel.optional(),
  address: l1Address,
  comingSoon: z.literal(true).optional(),
})

const acrossSchema = z.strictObject({
  apiUrl: httpUrl,
  multicallHandler: l1Address.optional(),
  spokePool: l1Address.optional(),
  chains: z.array(
    z.strictObject({
      chainId: z.int().positive(),
      name: nonEmpty,
      etaMinutes: z.int().positive(),
      rpcUrl: httpUrl,
      in: z.array(inToken),
      out: z.array(outToken).optional(),
      contracts: z.array(l1Address).min(1).optional(),
    }),
  ),
})

function checkChains(
  { chains }: z.infer<typeof acrossSchema>,
  { l1ChainId }: FeatureContext,
): FeatureIssue[] {
  const issues: FeatureIssue[] = []
  const chainIds = new Set<number>()
  chains.forEach((chain, index) => {
    const at = ["chains", index]
    if (chain.chainId === l1ChainId)
      issues.push({ message: `lists the L1 chain ${chain.chainId}`, path: [...at, "chainId"] })
    if (chainIds.has(chain.chainId))
      issues.push({ message: `lists chain ${chain.chainId} twice`, path: [...at, "chainId"] })
    chainIds.add(chain.chainId)
    for (const direction of ["in", "out"] as const) {
      const symbols = new Set<string>()
      chain[direction]?.forEach((entry, tokenIndex) => {
        if (symbols.has(entry.symbol))
          issues.push({
            message: `lists ${entry.symbol} twice on chain ${chain.chainId}`,
            path: [...at, direction, tokenIndex, "symbol"],
          })
        symbols.add(entry.symbol)
      })
    }
  })
  return issues
}

const EXIT_ROLE = {
  project: "across",
  contracts: ["acrossBridgeEscrowFactory"],
  bridges: ["dai"],
  optional: true,
} as const

export const acrossFeature = defineFeature({
  id: "across",
  schema: acrossSchema,
  oxide: { exit: EXIT_ROLE },
  check: checkChains,
  onChain: ({ multicallHandler, spokePool, chains }) => ({
    l1Contracts: [
      ...(multicallHandler ? [{ path: ["multicallHandler"], address: multicallHandler }] : []),
      ...(spokePool ? [{ path: ["spokePool"], address: spokePool }] : []),
    ],
    chains: chains.map((chain, index) => ({
      path: ["chains", index],
      chainId: chain.chainId,
      rpcUrl: chain.rpcUrl,
      contracts: (chain.contracts ?? []).map((address, i) => ({
        path: ["chains", index, "contracts", i],
        address,
      })),
      tokens: (["in", "out"] as const).flatMap((direction) =>
        (chain[direction] ?? []).flatMap((token, i) =>
          "address" in token
            ? [
                {
                  path: ["chains", index, direction, i],
                  address: token.address,
                  symbol: token.label ?? token.symbol,
                },
              ]
            : [],
        ),
      ),
    })),
  }),
})

export type AcrossBridge = FeatureEntry<typeof acrossFeature>
export type AcrossChain = AcrossBridge["chains"][number]
export type BridgeToken = AcrossChain["in"][number]
