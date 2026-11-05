import {
  readExecutorSubsidy,
  readWithdrawalExecutor,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import { readSkyFactoryPortals, type SkyFactoryPortals } from "@obsidion/front-core"
import { getAddress, type Address, type PublicClient } from "viem"
import { readOnce } from "../../lib/once"

/** The page's reads of executor and escrow-factory immutables, each read once. */
export function withdrawalReads(client: () => PublicClient) {
  const executors = new Map<string, Promise<WithdrawalExecutor>>()
  const subsidies = new Map<string, Promise<Address>>()
  const factoryPortals = new Map<string, Promise<SkyFactoryPortals>>()
  return {
    withdrawalExecutorAt: (address: Address, kind: WithdrawalExecutorKind = "plain") =>
      readOnce(executors, `${kind}:${getAddress(address)}`, () =>
        readWithdrawalExecutor(client(), address, kind),
      ),
    executorSubsidyAt: (address: Address) =>
      readOnce(subsidies, getAddress(address), () => readExecutorSubsidy(client(), address)),
    skyFactoryPortalsAt: (factory: Address) =>
      readOnce(factoryPortals, getAddress(factory), () => readSkyFactoryPortals(client(), factory)),
  }
}
