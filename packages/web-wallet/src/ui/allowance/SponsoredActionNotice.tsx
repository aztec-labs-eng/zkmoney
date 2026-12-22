import { allowanceProvesBlock } from "@obsidion/front-core"
import { sponsoredActionBlock } from "@obsidion/wallet-features/allowance/allowanceView"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { useSession } from "../../session/session"

export function useSponsoredActionBlock(enabled: boolean): string | undefined {
  const { snapshot } = useSponsoredAllowance(useSession(), enabled)
  return enabled ? sponsoredActionBlock(allowanceProvesBlock(snapshot)) : undefined
}

export function SponsoredActionNotice({ reason }: { reason: string | undefined }) {
  if (!reason) return null
  return (
    <p className="ww-allowance-notice" data-testid="sponsored-action-blocked">
      <span aria-hidden="true">⚠ </span>
      {reason}
    </p>
  )
}
