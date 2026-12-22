import type { Address } from "viem"
import { isEtherfiCash } from "@obsidion/front-core"
import { factsUnread } from "@obsidion/wallet-features/addressFacts"
import { useAddressFacts } from "@obsidion/wallet-features/flows/useAddressFacts"
import { useEtherfiAddressVerdict } from "@obsidion/wallet-features/flows/useEtherfiAddressVerdict"
import { ratePrivacy } from "@obsidion/wallet-features/walletPrivacy"
import { useSession } from "../../../../session/session"
import { AddressPrivacy } from "../../../parts/AddressPrivacy/AddressPrivacy"
import { useL1Links } from "../../../parts/detailRows"

/** How long the reads may run before they count as unanswered. */
const READ_WAIT_MS = 5_000

/**
 * The privacy rating of the address a withdrawal pays, once its screening clears. It only informs:
 * the withdrawal never waits on it. The reads start with the screening, not after it.
 */
export function RecipientPrivacy({ address, cleared }: { address: Address; cleared: boolean }) {
  const session = useSession()
  const read = useAddressFacts(session, address, READ_WAIT_MS)
  const etherfi = useEtherfiAddressVerdict(session, address, READ_WAIT_MS)
  const { l1AddressUrl } = useL1Links()
  if (!cleared) return null
  return (
    <AddressPrivacy
      reading={read.kind === "checking" || etherfi.kind === "checking"}
      failed={factsUnread(read)}
      privacy={
        read.kind === "read" ? ratePrivacy(read.facts, isEtherfiCash(etherfi.kind)) : undefined
      }
      explorer={l1AddressUrl(address)}
      onRetry={() => {
        read.retry()
        if (etherfi.kind === "unknown") etherfi.retry()
      }}
    />
  )
}
