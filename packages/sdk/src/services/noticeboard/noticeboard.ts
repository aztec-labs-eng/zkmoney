import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { type ContractService, DEFAULT_CONTRACTS, registerContractInPXE } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  bundledClasses,
  classOnlyInstance,
  type ContractClasses,
} from "../helpers/contractClasses.js"

export const NOTICEBOARD_POSTS_PER_CALL = 8

export interface NoticeboardPost {
  tag: Fr
  payload: Fr[]
}

export const bundledNoticeboard = bundledClasses(DEFAULT_CONTRACTS.noticeboard)

export type NoticeboardPoster = ContractClasses & Pick<ContractService, "getConfiguredClassId">

async function postClassId(contractService: NoticeboardPoster): Promise<string> {
  let served: string | undefined
  try {
    served = contractService.getConfiguredClassId(DEFAULT_CONTRACTS.noticeboard)
  } catch {}
  return served ?? (await contractService.getKnownClassIds(DEFAULT_CONTRACTS.noticeboard))[0]!
}

export async function noticeboardPostInteractions(
  wallet: ObsidionWallet,
  contractService: NoticeboardPoster,
  posts: readonly NoticeboardPost[],
): Promise<ContractFunctionInteraction[]> {
  if (posts.length === 0) return []
  const artifact = await contractService.getArtifactForClass(
    await postClassId(contractService),
    DEFAULT_CONTRACTS.noticeboard,
  )
  const instance = await classOnlyInstance(artifact)
  await registerContractInPXE(wallet.pxe, instance, artifact)
  const noticeboard = Contract.at(instance.address, artifact, wallet)
  const calls: ContractFunctionInteraction[] = []
  for (let start = 0; start < posts.length; start += NOTICEBOARD_POSTS_PER_CALL) {
    const batch = posts.slice(start, start + NOTICEBOARD_POSTS_PER_CALL)
    const padded = Array.from({ length: NOTICEBOARD_POSTS_PER_CALL }, (_, i) => batch[i])
    calls.push(
      noticeboard.methods.post!(
        padded.map((post) => post?.tag ?? Fr.ZERO),
        padded.map(
          (post) =>
            post?.payload ?? Array.from({ length: PRIVATE_LOG_CIPHERTEXT_LEN }, () => Fr.ZERO),
        ),
        batch.length,
      ),
    )
  }
  return calls
}
