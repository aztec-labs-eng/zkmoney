import { useState } from "react"
import { SettingsRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useCredential } from "@obsidion/wallet-features/flows/verified/useCredential"
import { verifyFlowPorts } from "@obsidion/wallet-features/flows/verified/verifyFlowPorts"
import {
  selectCredentialAction,
  selectCredentialDetail,
} from "@obsidion/wallet-features/verified/credential"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { useSession } from "../../../session/session"
import { VerifySheet } from "../VerifySheet/VerifySheet"
import styles from "./CredentialRow.module.css"

/** Where the account's ID verification stands. Shows nothing until the credential is read. */
export function CredentialRow() {
  const session = useSession()
  const now = useStore(session.page.wallClock)
  const standing = useCredential(session, Math.floor(now / 1000))
  const ports = verifyFlowPorts(session)
  const [verifying, setVerifying] = useState(false)
  if (!standing) return null
  const action = ports && selectCredentialAction(standing)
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
        trailing={
          action && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={() => setVerifying(true)}
            >
              {action}
            </button>
          )
        }
      />
      {verifying && ports && <VerifySheet ports={ports} onClose={() => setVerifying(false)} />}
    </div>
  )
}
