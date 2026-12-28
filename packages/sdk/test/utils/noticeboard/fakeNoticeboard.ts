import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { MAX_LOGS_PER_TAG, MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import type { PrivateLogsByTagsFetcher } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import type { ContractName } from "@obsidion/core/types"
import type { ContractClasses } from "../../../src/services/helpers/contractClasses.js"
import { classSiloedTags } from "../../../src/services/noticeboard/classSiloedTags.js"
import {
  bundledNoticeboard,
  type NoticeboardPost,
} from "../../../src/services/noticeboard/noticeboard.js"

type Query = Parameters<PrivateLogsByTagsFetcher["getPrivateLogsByTags"]>[0]

/** The Noticeboard and the link locator as a node serves them: up to 100 tags a call, and 20 logs a tag. */
export function fakeNoticeboard() {
  const posts = new Map<string, { logData: Fr[]; blockNumber: number }[]>()
  const calls: number[] = []
  let head = 0
  const getPrivateLogsByTags = async ({ tags, fromBlock }: Query) => {
    if (tags.length > MAX_RPC_LEN) throw new Error("too many tags in one call")
    calls.push(tags.length)
    return tags.map((query) => {
      const { tag, afterLog } = "tag" in query ? query : { tag: query, afterLog: undefined }
      return (posts.get(String(tag)) ?? [])
        .filter(({ blockNumber }) => blockNumber >= Number(fromBlock ?? 0))
        .filter(({ blockNumber }) => !afterLog || blockNumber > Number(afterLog.blockNumber))
        .slice(0, MAX_LOGS_PER_TAG)
        .map((log) => ({
          ...log,
          blockTimestamp: BigInt(log.blockNumber),
          txHash: `0x${log.blockNumber.toString(16).padStart(64, "0")}`,
          txIndexWithinBlock: 0,
          logIndexWithinTx: 0,
        }))
    })
  }
  return {
    calls,
    node: { getPrivateLogsByTags } as unknown as PrivateLogsByTagsFetcher,
    pass(blocks: number) {
      head += blocks
    },
    async add(
      { tag, payload }: NoticeboardPost,
      [classes, contract]: [ContractClasses, ContractName] = [
        bundledNoticeboard,
        DEFAULT_CONTRACTS.noticeboard,
      ],
    ) {
      const blockNumber = ++head
      for (const siloed of await classSiloedTags(classes, contract, tag)) {
        const key = String(siloed)
        posts.set(key, [...(posts.get(key) ?? []), { logData: [tag, ...payload], blockNumber }])
      }
    },
  }
}

/** An account as `AccountMessages` reads it, with real keys. */
export async function messageAccount() {
  const secret = Fr.random()
  const complete = await CompleteAddress.fromSecretKeyAndPartialAddress(secret, Fr.random())
  const preaddress = await complete.getPreaddress()
  const viewingKey = deriveMasterIncomingViewingSecretKey(secret)
  return {
    getAddress: () => complete.address,
    getEncryptionSecret: () => computeAddressSecret(preaddress, viewingKey),
  }
}
