import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  L1SwapEscrowReader,
  L1WithdrawalFinalizationReader,
  readExecutorSubsidy,
  readWithdrawalExecutor,
  SwapOnWithdrawSimulator,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import {
  keyedResource,
  findBlockAtTime,
  readSkyFactoryPortals,
  resolveWithdrawalWiring,
  type TrackerRails,
} from "@obsidion/front-core"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { requireTupleField } from "../../config/oxideTuple"

const key = (address: Address) => getAddress(address)

/**
 * The tracker's L1 readers over `tuple`; null when the tuple lacks the oxide-rails coordinates,
 * where withdrawals are unavailable.
 */
export function trackerRails(client: PublicClient, tuple: OxideEnvTuple): TrackerRails | null {
  const wiring = resolveWithdrawalWiring(tuple)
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
      l1BlockAt: async (ms) =>
        findBlockAtTime(publicClient, Math.floor(ms / 1000), await publicClient.getBlockNumber()),
    }
  )
}

/** The page's reads of executor and escrow-factory immutables, each read once. */
export function withdrawalReads(client: () => PublicClient) {
  // Each keeps the deployment reads (escrow implementation, feed, balance slot) across simulations.
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const simulators = keyedResource(
    "swapSimulator",
    async (_key: string, tuple: OxideEnvTuple) =>
      new SwapOnWithdrawSimulator(client(), {
        swapEscrowFactoryV2: requireTupleField(tuple, "swapEscrowFactoryV2") as Address,
        operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
        token: requireTupleField(tuple, "token") as Address,
      }),
  )
  return {
    swapSimulator: (tuple: OxideEnvTuple) =>
      simulators(
        [tuple.swapEscrowFactoryV2, tuple.operationExecutor, tuple.token].join("|"),
        tuple,
      ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    withdrawalExecutorAt: keyedResource(
      "withdrawalExecutor",
      (address: Address, kind: WithdrawalExecutorKind = "plain") =>
        readWithdrawalExecutor(client(), address, kind),
      { key: (address, kind = "plain") => `${kind}:${getAddress(address)}` },
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    executorSubsidyAt: keyedResource(
      "executorSubsidy",
      (address: Address) => readExecutorSubsidy(client(), address),
      { key },
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    skyFactoryPortalsAt: keyedResource(
      "skyFactoryPortals",
      (factory: Address) => readSkyFactoryPortals(client(), factory),
      { key },
    ),
  }
}
