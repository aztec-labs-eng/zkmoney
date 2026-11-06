import { l2ExplorerTxEffectsBase, useResource } from "@obsidion/front-core"
import { useSession } from "../session/session"

/**
 * The L2 explorer link for each hash of a row made on rollup `networkId`: a retired generation's row
 * links to that generation's explorer. Null while the rollup resolves, so no link opens on the
 * wrong explorer.
 */
export function useL2TxUrl(networkId: string | undefined): ((txHash: string) => string) | null {
  const session = useSession()
  const { config, chain } = session.page
  // eslint-disable-next-line local/held-service -- ZKM-1852
  const active = useResource(session.wallet)?.networkId
  const retired = networkId && networkId.toLowerCase() !== active?.toLowerCase()
  const major = useResource(retired ? chain.retiredRollupMajor(networkId) : null, true)
  if (retired && major === undefined) return null
  const base = l2ExplorerTxEffectsBase(config.network, config.nodeUrl, major ?? undefined)
  return (txHash) => `${base}${txHash}`
}
