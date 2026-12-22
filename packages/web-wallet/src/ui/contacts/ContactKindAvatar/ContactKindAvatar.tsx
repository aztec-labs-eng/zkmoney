import type { ContactRow as DirectoryRow } from "@obsidion/front-core"
import { ContactAvatar } from "@obsidion/web-ds"
import etherfiLogo from "../../../assets/apps/etherfi.webp"
import { contactKindOf } from "../contactKinds"

export function ContactKindAvatar({
  contact,
  name,
  size,
  saved,
}: {
  contact: Pick<DirectoryRow, "addressKind" | "provider">
  name: string
  size?: number
  saved?: boolean
}) {
  const kind = contactKindOf(contact)
  if (kind === "app") return <ContactAvatar kind="logo" name={name} src={etherfiLogo} size={size} />
  return <ContactAvatar kind={kind} name={name} size={size} saved={saved} />
}
