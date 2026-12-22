import { selectInvestTokens, UNREAD, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectAssetUnits, type AssetUnits, type AssetWords } from "./assetUnits"

export function useAssetUnits({
  moveCommands,
  page,
}: Pick<Session, "moveCommands"> & {
  page: {
    chain: Pick<Session["page"]["chain"], "spotHoldings">
    config: { investCopy: AssetWords }
  }
}): AssetUnits | undefined {
  const { investCopy } = page.config
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, (assets) =>
    selectAssetUnits(assets, investCopy),
  )
}

export function useDeploymentInvestTokens({
  page,
}: {
  page: { chain: Pick<Session["page"]["chain"], "spotHoldings"> }
}): ReadonlySet<string> | null | undefined {
  return useStore(page.chain.spotHoldings, (s) =>
    s.status === "failed" && !s.refreshing ? null : selectInvestTokens(s),
  )
}
