import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { errorMessage } from "../../../errors/catalog"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

/** A new device: finds this account's vaults on the node from the account secret alone. */
export function RecoveryPanel({ flow, onClose }: { flow: CardFlow; onClose: () => void }) {
  const ui = useStore(flow.state)
  const [found, setFound] = useState<number | undefined>()
  return (
    <div className={styles.stack} data-testid="card-recovery">
      <PanelHeader title={copy.recovery.title} onBack={onClose} />
      <p className={styles.muted}>{copy.recovery.body}</p>
      {found !== undefined && <p>{found > 0 ? copy.recovery.found : copy.recovery.none}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={ui.busy === "find" ? copy.recovery.searching : copy.recovery.find}
        isLoading={ui.busy === "find"}
        onClick={() =>
          void flow.findVaults().then(async () => {
            const k = await flow.kit.ready()
            setFound((await k.vault.findVaults()).length)
          })
        }
        testId="card-recovery-find"
      />
    </div>
  )
}
