import {
  readExecutorSubsidy,
  readWithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import { keyedResource, readSkyFactoryPortals } from "@obsidion/front-core"
import { getAddress, type Address, type PublicClient } from "viem"

const key = (address: Address) => getAddress(address)

/** The page's reads of executor and escrow-factory immutables, each read once. */
export function withdrawalReads(client: () => PublicClient) {
  return {
    withdrawalExecutorAt: keyedResource(
      "withdrawalExecutor",
      (address: Address, kind: WithdrawalExecutorKind = "plain") =>
        readWithdrawalExecutor(client(), address, kind),
      { key: (address, kind = "plain") => `${kind}:${getAddress(address)}` },
    ),
    executorSubsidyAt: keyedResource(
      "executorSubsidy",
      (address: Address) => readExecutorSubsidy(client(), address),
      { key },
    ),
    skyFactoryPortalsAt: keyedResource(
      "skyFactoryPortals",
      (factory: Address) => readSkyFactoryPortals(client(), factory),
      { key },
    ),
  }
}
