import { InviteCard } from "@obsidion/web-ds"
import { useCopy, useLinkSharing } from "../../../ui/hooks"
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
  // Each capsule says what it did, as on main: Share without a share sheet copies the link instead.
  const { copied, copy: copyText } = useCopy()
  const { copied: shared, share } = useLinkSharing(url, copy.title)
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
