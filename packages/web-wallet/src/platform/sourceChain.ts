/**
 * Opening a retired deployment's chain: its rollup through the node the profile names for it, or
 * another generation's session when that node runs another Aztec generation.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  OpenSourceChain,
  SourceChain,
} from "@obsidion/wallet-features/engine/migration/sourceSipaSources"
import type { WebAlphaAuthService } from "./auth/WebAlphaAuthService"
import { openSourceGenerationSession, type SourcePage } from "./sourceGeneration"
import { openSourceRollupWallet, type SourceRollupWallet } from "./sourceRollupWallet"

type SourceAuth = Pick<WebAlphaAuthService, "getSecretKey" | "sessionKeys">

/** The account on a retired tuple's rollup; the active wallet when the tuple is on this rollup. */
export async function sourceChain(
  page: SourcePage,
  active: SourceRollupWallet,
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
  auth: SourceAuth,
): Promise<SourceChain> {
  if (historic.rollupVersion === current.rollupVersion) return { kind: "pxe", ...active }
  const { config } = page
  const nodeUrl = config.sourceRollupNodes?.get(historic.portal.toLowerCase())
  if (!nodeUrl)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(`No node is configured for the network of portal ${historic.portal}`)
  if (await page.chain.nodeGenerations.isOther(nodeUrl))
    return {
      kind: "generation",
      session: await openSourceGenerationSession(page, nodeUrl, active.account, auth),
    }
  return { kind: "pxe", ...(await openSourceRollupWallet(config, nodeUrl, active, auth)) }
}

/** {@link sourceChain} on `page` with `auth`, as the migration's readers take it from their caller. */
export const sourceChainOpener =
  (page: SourcePage, auth: SourceAuth): OpenSourceChain =>
  (active, current, historic) =>
    sourceChain(page, active, current, historic, auth)
