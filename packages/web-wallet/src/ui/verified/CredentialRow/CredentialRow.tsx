import { RowChevron, SettingsRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import {
  selectCredentialAction,
  selectCredentialDetail,
  type CredentialStanding,
} from "@obsidion/wallet-features/verified/credential"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { useSession } from "../../../session/session"

/** Settings' ID verification row: where the credential stands. It opens the scan when one is due. */
export function CredentialRow({
  standing,
  onClick,
}: {
  standing: CredentialStanding
  onClick: () => void
}) {
  const now = useStore(useSession().page.wallClock)
  const due = selectCredentialAction(standing) !== undefined
  return (
    <SettingsRow
      icon="check-seal"
      label={copy.credential.title}
      description={selectCredentialDetail(standing, now)}
      onClick={due ? onClick : undefined}
      trailing={due ? <RowChevron /> : undefined}
    />
  )
}
