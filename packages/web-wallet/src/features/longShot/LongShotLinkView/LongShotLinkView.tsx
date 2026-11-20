/** `/link#…` for a Long shot: a short link is looked up on chain, a full one opens the game arena. */
import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { encodeLongShotInline, resolveShortLongShot, type LongShotLink } from "@obsidion/sdk"
import { AuroraBackground, GradientText, Icon } from "@obsidion/web-ds"
import { enteredIdentity } from "../../../session/account"
import { chainOf, useSession } from "../../../session/session"
import { BootSplash } from "../../../ui/PxeBoot"
import { useShortLinkLookup } from "../../shortLinks"
import { LongShotScreen } from "../LongShotScreen/LongShotScreen"
import copy from "./LongShotLinkView.copy"
import styles from "./LongShotLinkView.module.css"

export function ShortLongShotView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const resolve = useMemo(() => {
    if (!walletBuilt || !contracts) return undefined
    return async () => {
      const { wallet, contractService } = await chainOf(session)
      const link = await resolveShortLongShot({ node: wallet.node, contractService }, seed)
      return link && encodeLongShotInline(link)
    }
  }, [session, walletBuilt, contracts, seed])
  useShortLinkLookup(resolve, (fragment) => navigate(`/link#${fragment}`, { replace: true }))
  return <BootSplash />
}

export function LongShotLinkView({ link, fragment }: { link: LongShotLink; fragment: string }) {
  const { identity, device, page } = useSession()
  // Pinned to this mount, as the paylink page's.
  const [account] = useState(
    () => enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId) !== null,
  )
  return (
    <div className={styles.stage}>
      <div className={styles.bg}>
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
      </div>
      <div className={styles.vignette} />
      <header className={styles.chrome}>
        <div className={styles.brand}>
          <Icon name="lock-shield" size={20} color="#A000FF" />
          <GradientText gradient="brand" size={18} weight={700}>
            {copy.brand}
          </GradientText>
        </div>
        <span className={styles.pill}>{copy.game}</span>
      </header>
      <main className={styles.main}>
        <LongShotScreen key={fragment} link={link} fragment={fragment} account={account} />
      </main>
    </div>
  )
}
