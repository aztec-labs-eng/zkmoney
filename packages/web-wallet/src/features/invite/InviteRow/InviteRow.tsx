import { InviteCard } from "@obsidion/web-ds"
import { useLinkSharing } from "../../../ui/hooks"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { useSession } from "../../../session/session"
import copy from "./InviteRow.copy"

/** Invite friends across the page: the link and Share on desktop, Copy link and Share on a phone. */
export function InviteRow() {
  const phone = usePhoneLayout()
  const { code } = useInvite(useSession())
  const url = code && `https://${inviteLink(code, location.hostname)}`
  const { copied, copy: copyInvite, share } = useLinkSharing(url, copy.title)
  if (!code) return null
  return (
    <InviteCard
      layout="row"
      title={copy.title}
      body={copy.body}
      link={phone ? undefined : inviteLink(code, location.hostname)}
      copyLabel={copied ? copy.copied : phone ? copy.copyLink : copy.copy}
      onCopy={() => void copyInvite()}
      shareLabel={copy.share}
      onShare={() => void share()}
    />
  )
}
