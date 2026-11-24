import { decodePaylinkInline, readPaylinkEscrowNote } from "@obsidion/sdk"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { ChainFacts } from "@obsidion/front-core/headless"
import { findHistoricTuple } from "../migration/historicTokenContext"

/** What a link's source reads of its page: the pinned tuple, and the config the old ones are found by. */
export interface PaylinkSourcePage {
  config: Parameters<typeof findHistoricTuple>[0]
  chain: Pick<ChainFacts, "oxideTuple">
}

export async function paylinkTuple(
  page: PaylinkSourcePage,
  tokenAddress: string,
): Promise<OxideEnvTuple> {
  const active = await page.chain.oxideTuple.read()
  if (active.l2Token.toLowerCase() === tokenAddress.toLowerCase()) return active
  const source = await findHistoricTuple(page.config, tokenAddress)
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!source) throw new Error("This link's token deployment is unavailable")
  return source
}

export async function readPaylinkSource(
  deps: { wallet: ObsidionWallet; contractService: ContractService },
  fragment: string,
  page: PaylinkSourcePage,
) {
  const params = decodePaylinkInline(fragment)
  const note = await readPaylinkEscrowNote(deps, params)
  const tuple = await paylinkTuple(page, note.tokenAddress.toString())
  return { params, note, tuple }
}

export function assertPaylinkSwapSource(
  swap: { source: { portal: string; l2Token: string } } | undefined,
  tuple: OxideEnvTuple,
): void {
  if (
    swap &&
    (swap.source.portal.toLowerCase() !== tuple.portal.toLowerCase() ||
      swap.source.l2Token.toLowerCase() !== tuple.l2Token.toLowerCase())
  ) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("The swap plan belongs to another token deployment")
  }
}
