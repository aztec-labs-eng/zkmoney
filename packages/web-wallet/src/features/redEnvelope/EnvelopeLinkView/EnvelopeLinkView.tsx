/**
 * `/link#…` for a red envelope, inside `LinkRoute`'s single-column game frame: a short link is looked up on chain, a
 * full one opens the envelope.
 */
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Spinner } from "@obsidion/web-ds"
import {
  encodeRedEnvelopeInline,
  resolveShortRedEnvelope,
  type RedEnvelopeLink,
} from "@obsidion/sdk"
import { enteredIdentity } from "../../../session/account"
import { chainOf, useSession } from "../../../session/session"
import { useShortLinkLookup } from "../../shortLinks"
import { EnvelopeScreen } from "../EnvelopeScreen/EnvelopeScreen"
import styles from "./EnvelopeLinkView.module.css"

export function ShortEnvelopeView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const resolve = useMemo(() => {
    if (!walletBuilt || !contracts) return undefined
    return async () => {
      const { wallet, contractService } = await chainOf(session)
      const link = await resolveShortRedEnvelope({ node: wallet.node, contractService }, seed)
      return link && encodeRedEnvelopeInline(link)
    }
  }, [session, walletBuilt, contracts, seed])
  useShortLinkLookup(resolve, (fragment) => navigate(`/link#${fragment}`, { replace: true }))
  return (
    <div className={styles.lookup}>
      <Spinner size={20} />
    </div>
  )
}

export function EnvelopeLinkView({
  link,
  fragment,
  visitor = false,
}: {
  link: RedEnvelopeLink
  fragment: string
  /** Shows the envelope as a visitor sees it, whoever is signed in: a demo page's mock only. */
  visitor?: boolean
}) {
  const { identity, device, page } = useSession()
  // Pinned to this mount, as the paylink page's.
  const [account] = useState(
    () =>
      !visitor &&
      enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId) !== null,
  )
  return <EnvelopeScreen key={fragment} link={link} fragment={fragment} account={account} />
}
