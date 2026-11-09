import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ConfigBridge } from "@obsidion/config-client"
import {
  fetchAcrossDepositStatus,
  L1SwapEscrowReader,
  L1WithdrawalFinalizationReader,
  readExecutorSubsidy,
  readWithdrawalExecutor,
  SwapOnWithdrawSimulator,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import {
  keyedService,
  findBlockAtTime,
  readSkyFactoryPortals,
  resolveWithdrawalWiring,
  type FillReader,
  type QueryFactory,
  type SkyFactoryPortals,
  type TrackerRails,
} from "@obsidion/front-core"
import { createPublicClient, http, type Address, type Hex, type PublicClient } from "viem"
import { requireTupleField } from "../../config/oxideTuple"
import { bridgeChainFor } from "../../session/walletChains"
import { fillReader } from "../deposit/bridgeChains"

/**
 * The tracker's L1 readers over `tuple`, and its readers of `bridge`'s fills; null when the tuple
 * lacks the oxide-rails coordinates, where withdrawals are unavailable.
 */
export function trackerRails(
  client: PublicClient,
  tuple: OxideEnvTuple,
  bridge: ConfigBridge | undefined,
): TrackerRails | null {
  const wiring = resolveWithdrawalWiring(tuple)
  const fills = new Map<number, FillReader>()
  const destinationFills = (chainId: number): FillReader | undefined => {
    const chain = bridge?.chains.find((c) => c.chainId === chainId)
    if (!chain) return undefined
    let reader = fills.get(chainId)
    if (!reader) {
      reader = fillReader(
        createPublicClient({ chain: bridgeChainFor(chain), transport: http(chain.rpcUrl) }),
      )
      fills.set(chainId, reader)
    }
    return reader
  }
  const publicClient = client as unknown as ConstructorParameters<
    typeof L1WithdrawalFinalizationReader
  >[0]
  const readerFor = (d: { portal: Hex }) =>
    new L1WithdrawalFinalizationReader(publicClient, { portal: d.portal })
  return (
    wiring && {
      finalizationReader: readerFor(wiring),
      deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
      // A burn on a since-retired deployment finalizes on ITS portal, not the live one.
      readerForDeployment: readerFor,
      // The swap leg watches the escrow itself; the factory comes off each record.
      swapEscrowReader: new L1SwapEscrowReader(publicClient, {
        dai: requireTupleField(tuple, "token") as Address,
      }),
      // A bridge-out's fill on the other chain, as Across reports the escrow's deposit.
      bridgeStatus: async (executeTxHash) => {
        const status = await fetchAcrossDepositStatus(executeTxHash, {
          baseUrl: bridge?.provider === "across" ? bridge.apiUrl : undefined,
        })
        if (status?.status === "filled" || status?.status === "refunded") return status
        return status && { status: "pending" }
      },
      bridgeFill: async (chainId, fillTxHash, recipient) =>
        (await destinationFills(chainId)?.fill(fillTxHash, recipient))?.value,
      l1BlockAt: async (ms) =>
        findBlockAtTime(publicClient, Math.floor(ms / 1000), await publicClient.getBlockNumber()),
    }
  )
}

/** The page's reads of executor and escrow-factory immutables, each read once. */
export function withdrawalReads(client: () => PublicClient, query: QueryFactory) {
  const executors = query<[Address, WithdrawalExecutorKind], WithdrawalExecutor>(
    "withdrawalExecutor",
    { load: (address, kind) => readWithdrawalExecutor(client(), address, kind) },
  )
  return {
    // Each keeps the deployment reads (escrow implementation, feed, balance slot) across simulations.
    swapSimulator: keyedService(
      "swapSimulator",
      {
        retry: "manual",
        key: (tuple: OxideEnvTuple) => [
          tuple.swapEscrowFactoryV2,
          tuple.operationExecutor,
          tuple.token,
        ],
      },
      async ([tuple]) =>
        new SwapOnWithdrawSimulator(client(), {
          swapEscrowFactoryV2: requireTupleField(tuple, "swapEscrowFactoryV2") as Address,
          operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
          token: requireTupleField(tuple, "token") as Address,
        }),
    ),
    withdrawalExecutorAt: (address: Address, kind: WithdrawalExecutorKind = "plain") =>
      executors(address, kind),
    executorSubsidyAt: query<[Address], Address>("executorSubsidy", {
      load: (address) => readExecutorSubsidy(client(), address),
    }),
    skyFactoryPortalsAt: query<[Address], SkyFactoryPortals>("skyFactoryPortals", {
      load: (factory) => readSkyFactoryPortals(client(), factory),
    }),
  }
}
