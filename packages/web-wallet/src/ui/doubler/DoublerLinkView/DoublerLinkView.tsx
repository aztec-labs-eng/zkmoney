/** `/link#…` for a doubler: a short link is looked up on chain, a full one opens the game. */
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { encodeDoublerInline, resolveShortDoubler, type DoublerLink } from "@obsidion/sdk"
import { enteredIdentity } from "../../../session/account"
import { chainOf } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { useShortLinkLookup } from "@obsidion/wallet-features/flows/useShortLinkLookup"
import { DoublerScreen } from "../DoublerScreen/DoublerScreen"
import { GameLoading } from "../GameLoading/GameLoading"

export function ShortDoublerView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const resolve = useMemo(() => {
    if (!walletBuilt || !contracts) return undefined
    return async () => {
      const { wallet, contractService } = await chainOf(session)
      const link = await resolveShortDoubler({ node: wallet.node, contractService }, seed)
      return link && encodeDoublerInline(link)
    }
  }, [session, walletBuilt, contracts, seed])
  useShortLinkLookup(resolve, (fragment) => navigate(`/link#${fragment}`, { replace: true }))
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
