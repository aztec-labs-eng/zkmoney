/** `/link#…` for a doubler: a short link is looked up on chain, a full one opens the game. */
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { encodeDoublerInline, resolveShortDoubler, type DoublerLink } from "@obsidion/sdk"
import { enteredIdentity } from "../../../session/account"
import { chainOf } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { openShortLinkFlow } from "@obsidion/wallet-features/flows/shortLinkFlow"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { DoublerScreen } from "../DoublerScreen/DoublerScreen"
import { GameLoading } from "../GameLoading/GameLoading"

export function ShortDoublerView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  useScreenFlow(
    { open: (fragment: string) => navigate(`/link#${fragment}`, { replace: true }) },
    (latest) =>
      openShortLinkFlow(
        {
          page: session.page,
          seed,
          find: async (linkSeed, signal) => {
            const { wallet, contractService } = await chainOf(session, signal)
            const link = await resolveShortDoubler({ node: wallet.node, contractService }, linkSeed)
            return link && encodeDoublerInline(link)
          },
        },
        latest,
      ),
  )
  // The game's frame shows while its link is looked up: its kind is known once the lookup lands.
  return <GameLoading variant={undefined} />
}

export function DoublerLinkView({ link, fragment }: { link: DoublerLink; fragment: string }) {
  const { identity, device, page, doubler } = useSession()
  // Pinned to this mount, as the paylink page's.
  const [account] = useState(
    () => enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId) !== null,
  )
  // The game's kind is its class: known from the bundled artifacts, long before the game is read.
  const classic = useStore(doubler.classId("classic"))
  const pot = useStore(doubler.classId("pot"))
  const classId = link.classId.toString().toLowerCase()
  const variant =
    pot.status === "ready" && pot.value.toLowerCase() === classId
      ? "pot"
      : classic.status === "ready" && classic.value.toLowerCase() === classId
      ? "classic"
      : undefined
  return (
    <DoublerScreen
      key={fragment}
      link={link}
      fragment={fragment}
      account={account}
      variant={variant}
    />
  )
}
