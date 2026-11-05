import {
  readExecutorSubsidy,
  readWithdrawalExecutor,
  type WithdrawalExecutorKind,
} from "@obsidion/sdk"
import { readSkyFactoryPortals } from "@obsidion/front-core"
import { getAddress, type Address, type PublicClient } from "viem"
import { keyedRead } from "../../lib/once"

const key = (address: Address) => getAddress(address)

/** The page's reads of executor and escrow-factory immutables, each read once. */
export function withdrawalReads(client: () => PublicClient) {
  return {
    withdrawalExecutorAt: keyedRead(
      "withdrawalExecutor",
      (address: Address, kind: WithdrawalExecutorKind = "plain") =>
        readWithdrawalExecutor(client(), address, kind),
      { key: (address, kind = "plain") => `${kind}:${getAddress(address)}` },
    ),
    executorSubsidyAt: keyedRead(
      "executorSubsidy",
      (address: Address) => readExecutorSubsidy(client(), address),
      { key },
    ),
    skyFactoryPortalsAt: keyedRead(
      "skyFactoryPortals",
      (factory: Address) => readSkyFactoryPortals(client(), factory),
      { key },
    ),
  }
}
