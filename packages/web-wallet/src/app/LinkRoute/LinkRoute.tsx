/**
 * `/link#fragment` and `/p#fragment`: a game's link opens the game in the single-column frame a
 * paylink's page uses; any other link is a paylink's.
 */
import { useMemo, type ReactNode } from "react"
import { useLocation } from "react-router-dom"
import {
  decodeDoublerInline,
  decodeLinkFragment,
  decodeRedEnvelopeInline,
  LinkKind,
} from "@obsidion/sdk"
import { useSession } from "../../session/session"
import {
  DoublerLinkView,
  ShortDoublerView,
} from "../../features/doubler/DoublerLinkView/DoublerLinkView"
import {
  EnvelopeLinkView,
  ShortEnvelopeView,
} from "../../features/redEnvelope/EnvelopeLinkView/EnvelopeLinkView"
import { InvitationChrome } from "../../features/onboarding/InvitationChrome"
import { LinkViewScreen } from "../../features/paylink/LinkViewScreen"
import styles from "./LinkRoute.module.css"

export function LinkRoute() {
  const fragment = useLocation().hash.replace(/^#/, "")
  const short = useMemo(() => decodeLinkFragment(fragment), [fragment])
  const doubler = useMemo(() => {
    try {
      return decodeDoublerInline(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  const envelope = useMemo(() => {
    try {
      return decodeRedEnvelopeInline(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  if (short?.kind === LinkKind.RedEnvelope)
    return (
      <GameLinkFrame>
        <ShortEnvelopeView seed={short.seed} />
      </GameLinkFrame>
    )
  if (envelope)
    return (
      <GameLinkFrame>
        <EnvelopeLinkView link={envelope} fragment={fragment} />
      </GameLinkFrame>
    )
  if (short?.kind === LinkKind.Doubler)
    return (
      <GameLinkFrame>
        <ShortDoublerView seed={short.seed} />
      </GameLinkFrame>
    )
  if (doubler)
    return (
      <GameLinkFrame>
        <DoublerLinkView link={doubler} fragment={fragment} />
      </GameLinkFrame>
    )
  return <LinkViewScreen />
}

/** A game link's page: the game is the whole page. */
export function GameLinkFrame({ children }: { children: ReactNode }) {
  return (
    <InvitationChrome page={useSession().page}>
      <div className={styles.content}>{children}</div>
    </InvitationChrome>
  )
}
