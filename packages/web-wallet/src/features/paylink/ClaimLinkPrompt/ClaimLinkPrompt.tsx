import { useState } from "react"
import { peekClaimStash } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import { tabStash } from "../../../platform/storage/tabStash"
import { ClaimLinkSheet } from "../ClaimLinkSheet/ClaimLinkSheet"

/**
 * A landing page's claim of an inbound paylink stashed by /link, prompting until claimed or
 * dismissed. An activation surface's request for a claim opens its review whatever its state.
 */
export function ClaimLinkPrompt() {
  const [fragment, setFragment] = useState(() => peekClaimStash(tabStash))
  const { claims } = useSession()
  const requested = useStore(claims.state, (s) => s.requested)
  const shown = requested ?? fragment
  if (!shown) return null
  return (
    <ClaimLinkSheet
      key={shown}
      fragment={shown}
      requested={requested !== null}
      onDone={() => {
        claims.request(null)
        setFragment(null)
      }}
      onReviewClosed={() => {
        setFragment(shown)
        claims.request(null)
      }}
    />
  )
}
