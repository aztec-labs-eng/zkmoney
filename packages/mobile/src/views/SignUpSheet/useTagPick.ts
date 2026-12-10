import { useEffect, useRef, useState } from "react"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { foldTag, type TagPick } from "../../logic/signUp/tagPick"

/** How long typing rests before the page checks the tag. */
const CHECK_DELAY_MS = 350

/**
 * The tag step's field while `active`: it starts on the tag the page draws, and the page checks
 * each other tag once typing rests.
 */
export function useTagPick(
  engine: EngineClient,
  active: boolean,
): TagPick & { type(text: string): void } {
  const [typed, setTyped] = useState("")
  const [drawn, setDrawn] = useState<string | null>()
  const [check, setCheck] = useState<TagPick["check"]>()
  const touched = useRef(false)
  useEffect(() => {
    if (!active) return
    let live = true
    void engine.request("signUpTag", null).then((reply) => {
      if (!live) return
      setDrawn(reply.ok ? reply.value.tag : null)
      if (reply.ok && !touched.current) setTyped(reply.value.tag)
    })
    return () => {
      live = false
    }
  }, [engine, active])
  const tag = foldTag(typed)
  useEffect(() => {
    if (!active || !tag || tag === drawn) return
    let live = true
    const timer = setTimeout(() => {
      void engine.request("checkTag", { tag }).then((reply) => {
        if (live) setCheck({ tag, status: reply.ok ? reply.value.status : "unknown" })
      })
    }, CHECK_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [engine, active, tag, drawn])
  return {
    typed,
    ...(drawn !== undefined && { drawn }),
    ...(check && { check }),
    type(text) {
      touched.current = true
      setTyped(text)
    },
  }
}
