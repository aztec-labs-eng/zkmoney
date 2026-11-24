import { useEffect, useState } from "react"
import { recipientUpgraded, type ContactSession } from "./contactPay"

/** {@link recipientUpgraded} for a page: `undefined` while it reads, and `true` without a tag. */
export function useRecipientUpgraded(
  session: Pick<ContactSession, "page">,
  tag: string | undefined,
): boolean | undefined {
  const [answer, setAnswer] = useState<{ tag: string; upgraded: boolean }>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1943
  useEffect(() => {
    if (!tag) return
    let live = true
    void recipientUpgraded(session, tag).then((upgraded) => live && setAnswer({ tag, upgraded }))
    return () => {
      live = false
    }
  }, [session, tag])
  if (!tag) return true
  return answer?.tag === tag ? answer.upgraded : undefined
}
