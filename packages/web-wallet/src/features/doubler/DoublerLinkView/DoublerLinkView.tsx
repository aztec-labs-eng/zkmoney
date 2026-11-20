/** `/link#…` for a doubler: a short link is looked up on chain, a full one opens the game. */
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { encodeDoublerInline, resolveShortDoubler, type DoublerLink } from "@obsidion/sdk"
import { enteredIdentity } from "../../../session/account"
import { chainOf, useSession } from "../../../session/session"
import { OnboardingLayout } from "../../../ui/OnboardingLayout"
import { BootSplash } from "../../../ui/PxeBoot"
import { useShortLinkLookup } from "../../shortLinks"
import { DoublerScreen } from "../DoublerScreen/DoublerScreen"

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
  return <BootSplash />
}

export function DoublerLinkView({ link, fragment }: { link: DoublerLink; fragment: string }) {
  const { identity, device, page } = useSession()
  // Pinned to this mount, as the paylink page's.
  const [account] = useState(
    () => enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId) !== null,
  )
  return (
    <OnboardingLayout>
      <DoublerScreen key={fragment} link={link} fragment={fragment} account={account} />
    </OnboardingLayout>
  )
}
