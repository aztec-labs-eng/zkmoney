import { allowanceProvesBlock } from "@obsidion/front-core"
import { sponsoredActionBlock } from "@obsidion/wallet-features/allowance/allowanceView"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { useSession } from "../../session/session"

/**
 * Why the sponsored action on this sheet cannot be sent, or undefined. The allowance is read again
 * when the sheet enables it, since the last batch may have spent from it.
 */
export function useSponsoredActionBlock(enabled: boolean): string | undefined {
  const { snapshot } = useSponsoredAllowance(useSession(), enabled)
  return enabled ? sponsoredActionBlock(allowanceProvesBlock(snapshot)) : undefined
}

/** The reason beside the disabled action. */
export function SponsoredActionNotice({ reason }: { reason: string | undefined }) {
  if (!reason) return null
  return (
    <p className="ww-allowance-notice" data-testid="sponsored-action-blocked">
      <span aria-hidden="true">⚠ </span>
      {reason}
    </p>
  )
}
