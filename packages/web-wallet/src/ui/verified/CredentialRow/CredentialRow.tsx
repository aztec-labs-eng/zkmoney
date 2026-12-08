import { RowChevron, SettingsRow } from "@obsidion/web-ds"
import {
  selectCredentialAction,
  selectCredentialDetail,
  type CredentialStanding,
} from "@obsidion/wallet-features/verified/credential"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { formatLocalDate } from "../../../lib/date"

const endDay = (seconds: number) => formatLocalDate(new Date(seconds * 1000).toISOString())

/** Settings' ID verification row: where the credential stands. It opens the scan when one is due. */
export function CredentialRow({
  standing,
  onClick,
}: {
  standing: CredentialStanding
  onClick: () => void
}) {
  const due = selectCredentialAction(standing) !== undefined
  return (
    <SettingsRow
      icon="check-seal"
      label={copy.credential.title}
      description={selectCredentialDetail(standing, endDay)}
      onClick={due ? onClick : undefined}
      trailing={due ? <RowChevron /> : undefined}
    />
  )
}
