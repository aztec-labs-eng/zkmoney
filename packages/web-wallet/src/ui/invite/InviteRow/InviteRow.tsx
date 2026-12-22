import { InviteCard } from "@obsidion/web-ds"
import { useCopy, useLinkSharing } from "../../parts/hooks"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { useSession } from "../../../session/session"
import copy from "./InviteRow.copy"

export function InviteRow() {
  const phone = usePhoneLayout()
  const session = useSession()
  const { code } = useInvite(session)
  const url = code && `https://${inviteLink(code, location.hostname)}`
  const { copied, copy: copyText } = useCopy(session.page)
  const { copied: shared, share } = useLinkSharing(session.page, url, copy.title)
  if (!code || !url) return null
  return (
    <InviteCard
      layout="row"
      title={copy.title}
      body={copy.body}
      link={phone ? undefined : inviteLink(code, location.hostname)}
      copied={copied}
      copyLabel={copied ? copy.copied : phone ? copy.copyLink : copy.copy}
      onCopy={() => void copyText(url)}
      shareLabel={shared ? copy.shared : copy.share}
      onShare={() => void share()}
    />
  )
}
