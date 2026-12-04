/**
 * Shield from and unshield to the chains Across links to Ethereum: the routes the web wallet
 * offers, read from the profile's features document, so a deployment without the Across feature has
 * none. Ethereum stays the hub. A cross-chain shield is an Across deposit on the origin chain whose
 * recipient is the account's deposit address on Ethereum. A cross-chain unshield burns into an
 * Across escrow on Ethereum, which swaps the DAI and bridges it to the destination.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { UnsupportedAssetError, type Network } from "@kohaku-eth/plugins"
import { acrossEscrowFactory, acrossExit, type AcrossBridge } from "@obsidion/config-client"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  AcrossBridgeIn,
  deriveSwapEscrowRecoverySalt,
  requireTupleField,
  type BridgeInQuote,
  type SipaRow,
} from "@obsidion/front-core/headless"
import {
  acrossBridgeRoute,
  buildAcrossBridgeOut,
  quoteAcrossBridgeOnWithdraw,
  readWithdrawalExecutor,
  registerBroadcaster,
  type BridgeOutToken,
  type ObsidionWallet,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  createPublicClient,
  erc20Abi,
  http,
  isAddressEqual,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

/** An ERC-20 on a chain Across links to Ethereum. */
export interface ZkMoneyCrossChainAsset {
  __type: "erc20"
  contract: Address
  chainId: number
}

export type AcrossFeature = AcrossBridge

const origin = (across: AcrossFeature, chainId: number) => {
  const chain = across.chains.find((c) => c.chainId === chainId)
  if (!chain) throw new UnsupportedAssetError({ __type: "erc20", contract: "0x" as Address })
  return chain
}

/**
 * An Across route from `asset` on its chain to the L1 token of the same symbol that the deployment
 * takes, checked before anything is announced or quoted.
 */
export function bridgeIn(
  deps: {
    across: AcrossFeature
    network: Network
    l1: PublicClient
    l1ChainId: number
    rows: readonly SipaRow[]
  },
  asset: ZkMoneyCrossChainAsset,
) {
  const { across } = deps
  const listed = origin(across, asset.chainId).in.find(
    (t) => "address" in t && isAddressEqual(t.address as Address, asset.contract),
  )
  const landing =
    listed &&
    deps.rows
      .flatMap((row) => [row.token, ...row.swapped].map((token) => ({ row, token })))
      .find(({ row, token }) => token.symbol === listed.symbol && row.intents.includes("deposit"))
  if (!landing) throw new UnsupportedAssetError(asset)
  const fetchFn = deps.network.fetch.bind(deps.network) as typeof fetch
  const clientOf = (chainId: number) => {
    if (chainId === deps.l1ChainId) return deps.l1
    const rpcUrl = across.chains.find((c) => c.chainId === chainId)?.rpcUrl
    if (!rpcUrl) throw new Error(`the Across feature names no RPC for chain ${chainId}`)
    return createPublicClient({ transport: http(rpcUrl, { fetchFn }) })
  }
  const provider = new AcrossBridgeIn(
    across.apiUrl,
    {
      origin: new Map(across.chains.map((c) => [c.chainId, (c.contracts ?? []) as Address[]])),
      bridged: new Map(
        across.chains.map((c) => [
          c.chainId,
          new Map(c.in.flatMap((t) => ("address" in t ? [[t.symbol, t.address as Address]] : []))),
        ]),
      ),
      ...(across.multicallHandler && { multicallHandler: across.multicallHandler as Address }),
    },
    (chainId, token) =>
      clientOf(chainId).readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    fetchFn,
  )
  return {
    row: landing.row,
    /**
     * The deposit that lands on `recipient`, a deposit address on Ethereum. `amount` leaves the
     * origin chain and Across's fee comes out of it. `depositor` sends the deposit and gets an
     * unfilled one back.
     */
    quote: (amount: bigint, depositor: Address, recipient: Address): Promise<BridgeInQuote> =>
      provider.quote({
        originChainId: asset.chainId,
        inputToken: asset.contract,
        destinationChainId: deps.l1ChainId,
        outputToken: landing.token.address,
        outputSymbol: landing.token.symbol,
        depositor,
        recipient,
        inputAmount: amount,
      }),
  }
}

export interface BridgeOutQuoteDeps {
  /** The host's network, for Across's fee quote. */
  network: Network
  l1: PublicClient
  across: AcrossFeature
  deployment: OxideDeployment
  tuple: OxideEnvTuple
}

/**
 * The price of a burn of `amount` DAI into an Across escrow that swaps it to `output` and bridges
 * it to `output.chainId`: the plain executor's fee, the relayer's tip for running the escrow, and
 * Across's fee. Throws `UnsupportedAssetError` where the profile or the deployment has no route.
 */
export async function quoteBridgeOut(
  deps: BridgeOutQuoteDeps,
  output: ZkMoneyCrossChainAsset,
  amount: bigint,
) {
  const { across, tuple, l1 } = deps
  const listed = origin(across, output.chainId).out?.find((t) =>
    isAddressEqual(t.address as Address, output.contract),
  )
  const token = listed?.symbol as BridgeOutToken | undefined
  const route = token && acrossBridgeRoute(token, output.chainId)
  const factory = acrossEscrowFactory(acrossExit(across, deps.deployment), tuple) as
    | Address
    | undefined
  if (!token || !route || !factory) throw new UnsupportedAssetError(output)
  const dai = requireTupleField(tuple, "token") as Address
  const executor = await readWithdrawalExecutor(
    l1,
    requireTupleField(tuple, "plainWithdrawalExecutor") as Address,
    "plain",
  )
  const quote = await quoteAcrossBridgeOnWithdraw(
    l1,
    {
      acrossBridgeEscrowFactory: factory,
      operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      dai,
    },
    {
      route,
      amount,
      withdrawalFee: executor.fee,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 0n,
      escrowFunding: amount - executor.fee - WITHDRAW_RELAYER_TIP,
      sender: `0x${"5e".repeat(20)}`,
      acrossApiUrl: across.apiUrl,
      acrossFetch: deps.network.fetch.bind(deps.network) as typeof fetch,
    },
  )
  return { token, factory, dai, executor, ...quote }
}

export interface BridgeOutDeps extends BridgeOutQuoteDeps {
  wallet: ObsidionWallet
  from: AztecAddress
  /** The secret the escrow's recovery salt derives from. */
  depositSecret: Fr
  /** The L1 account that may recover what Across refunds to the escrow. */
  recoveryAccount: Address
}

/**
 * The withdrawal options of a burn of `amount` DAI into an Across escrow that swaps it to
 * `output` and bridges it to `recipient` on `output.chainId`, with the quote that priced it.
 */
export async function planBridgeOut(
  deps: BridgeOutDeps,
  output: ZkMoneyCrossChainAsset,
  amount: bigint,
  recipient: Address,
): Promise<{ withdrawal: WithdrawalOptions; minReceived: bigint; acrossFee: bigint }> {
  const { tuple, l1 } = deps
  const l2Broadcaster = requireTupleField(tuple, "l2Broadcaster")
  const [quote, broadcaster] = await Promise.all([
    quoteBridgeOut(deps, output, amount),
    registerBroadcaster(deps.wallet, deps.wallet.contractService, l2Broadcaster),
  ])
  const nonce = Fr.random().toString() as Hex
  const built = buildAcrossBridgeOut({
    broadcaster,
    l2Broadcaster,
    factory: quote.factory,
    dai: quote.dai,
    portal: requireTupleField(tuple, "portal") as Address,
    executor: { address: quote.executor.address, fee: quote.executor.fee },
    from: deps.from,
    amount,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip: 0n,
    token: quote.token,
    chainId: output.chainId,
    recipient,
    acrossFee: quote.acrossFee,
    minReceived: quote.minReceived,
    relayerTip: quote.tip.relayerTip,
    recovery: {
      account: deps.recoveryAccount,
      salt: deriveSwapEscrowRecoverySalt(deps.depositSecret, nonce),
    },
    nonce,
  })
  return {
    withdrawal: { tuple, l1, escrow: built.escrowOptions },
    minReceived: quote.minReceived,
    acrossFee: quote.acrossFee,
  }
}
