import { SettingsRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useCredential } from "@obsidion/wallet-features/flows/verified/useCredential"
import { selectCredentialDetail } from "@obsidion/wallet-features/verified/credential"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { useSession } from "../../../session/session"
import styles from "./CredentialRow.module.css"

/** Where the account's ID verification stands. Shows nothing until the credential is read. */
export function CredentialRow() {
  const session = useSession()
  const now = useStore(session.page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))
  if (!standing) return null
  return (
    <div
      className={styles.credentialRow}
      data-testid="credential-row"
      data-standing={standing.kind}
    >
      <SettingsRow
        icon="shield-check"
        label={copy.credential.title}
        description={selectCredentialDetail(standing, now)}
      />
    </div>
  )
}
