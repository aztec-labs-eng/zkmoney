/** `/link#…` for a hot potato: a short link is looked up on chain, a full one opens the game. */
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { encodeHotPotatoInline, resolveShortHotPotato, type HotPotatoLink } from "@obsidion/sdk"
import { enteredIdentity } from "../../../../session/account"
import { chainOf, useSession } from "../../../../session/session"
import { OnboardingLayout } from "../../../../ui/OnboardingLayout"
import { BootSplash } from "../../../../ui/PxeBoot"
import { useShortLinkLookup } from "../../../shortLinks"
import { HotPotatoScreen } from "../HotPotatoScreen/HotPotatoScreen"

export function ShortHotPotatoView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const resolve = useMemo(() => {
    if (!walletBuilt || !contracts) return undefined
    return async () => {
      const { wallet, contractService } = await chainOf(session)
      const link = await resolveShortHotPotato({ node: wallet.node, contractService }, seed)
      return link && encodeHotPotatoInline(link)
    }
  }, [session, walletBuilt, contracts, seed])
  useShortLinkLookup(resolve, (fragment) => navigate(`/link#${fragment}`, { replace: true }))
  return <BootSplash />
}

export function HotPotatoLinkView({ link, fragment }: { link: HotPotatoLink; fragment: string }) {
  const { identity, device, page } = useSession()
  // Pinned to this mount, as the paylink page's.
  const [account] = useState(
    () => enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId) !== null,
  )
  return (
    <OnboardingLayout>
      <HotPotatoScreen key={fragment} link={link} fragment={fragment} account={account} />
    </OnboardingLayout>
  )
}
