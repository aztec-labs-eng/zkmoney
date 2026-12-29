import { useState } from "react"
import { useEngineReply } from "../../hooks/useEngineReply"
import { typedTag } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { TagPick } from "../../logic/signUp/tagPick"

/** How long typing rests before the page checks the tag. */
const CHECK_DELAY_MS = 350

/**
 * The tag step's field: it starts on `tried`, the tag of the last try, else with `suggests` on the
 * tag the page draws, else empty. The page checks each other tag once typing rests.
 */
export function useTagPick(
  engine: EngineClient,
  suggests: boolean,
  tried: string | undefined,
): TagPick & { type(text: string): void } {
  const [text, type] = useState(tried)
  const draw = useEngineReply(engine, "signUpTag", suggests ? null : undefined)
  const drawn = !suggests || draw.failure ? null : draw.value?.tag
  const typed = text ?? drawn ?? ""
  const tag = typedTag(typed)
  const asked = tag && tag !== drawn ? { tag } : undefined
  const reply = useEngineReply(engine, "checkTag", asked, undefined, CHECK_DELAY_MS)
  const status = reply.failure ? "unknown" : reply.value?.status
  return {
    typed,
    ...(drawn !== undefined && { drawn }),
    ...(status && { check: { tag, status } }),
    type,
  }
}
