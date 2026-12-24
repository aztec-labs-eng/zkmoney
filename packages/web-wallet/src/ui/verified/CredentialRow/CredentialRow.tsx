import { MenuListRow } from "@obsidion/web-ds"
import {
  selectCredentialAction,
  selectCredentialDetail,
  type CredentialStanding,
} from "@obsidion/wallet-features/verified/credential"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { formatLocalDay } from "../../../lib/date"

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
    <MenuListRow
      icon="check-seal"
      title={copy.credential.title}
      subtitle={selectCredentialDetail(standing, formatLocalDay)}
      wrap
      onClick={due ? onClick : undefined}
    />
  )
}
