// The Noticeboard: a contract that is never deployed, whose one private function posts
// caller-encrypted, fixed-length payloads under tags only their holders can compute. It knows
// nothing of what a payload holds: each use keeps its own tag separators and codec, and finds its
// posts with `classSiloedTags`.

import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  registerContractInPXE,
} from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { classOnlyInstance, type ContractClasses } from "../helpers/contractClasses.js"

/** `post` takes this many payloads at most (the contract's `MAX_POSTS`). */
export const NOTICEBOARD_POSTS_PER_CALL = 8

/** One log to post: the unsiloed tag and its encrypted payload, which fills the log. */
export interface NoticeboardPost {
  tag: Fr
  payload: Fr[]
}

/** The bundled class alone, for a reader with no contract service, such as a signed-out browser. */
export const bundledNoticeboard: ContractClasses = {
  getArtifactForClass: () => getHardcodedArtifact(DEFAULT_CONTRACTS.noticeboard),
  getKnownClassIds: async () => {
    const instance = await classOnlyInstance(
      await getHardcodedArtifact(DEFAULT_CONTRACTS.noticeboard),
    )
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
}

/** The Noticeboard's classes, plus the class the deployment posts under. */
export type NoticeboardPoster = ContractClasses & Pick<ContractService, "getConfiguredClassId">

/**
 * The class new posts go out under: the deployment's when its profile states one, else the bundled
 * class, which every reader of this build also searches.
 */
async function postClassId(contractService: NoticeboardPoster): Promise<string> {
  let served: string | undefined
  try {
    served = contractService.getConfiguredClassId(DEFAULT_CONTRACTS.noticeboard)
  } catch {
    // The profile states no Noticeboard: the bundled class still reaches every reader.
  }
  return served ?? (await contractService.getKnownClassIds(DEFAULT_CONTRACTS.noticeboard))[0]!
}

/**
 * The `post` calls that publish `posts`, with the Noticeboard registered in the PXE: one call per
 * {@link NOTICEBOARD_POSTS_PER_CALL} posts, so everything a transaction carries usually takes one.
 */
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
