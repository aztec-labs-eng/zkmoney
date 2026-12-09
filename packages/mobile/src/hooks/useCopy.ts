import * as Clipboard from "expo-clipboard"
import { useState, useSyncExternalStore } from "react"
import { haptic } from "@obsidion/mobile-ds"
import { createCopy } from "../logic/copy/copy"

/** Puts text on the clipboard, with the success haptic once it lands. */
async function write(text: string) {
  const landed = await Clipboard.setStringAsync(text)
  if (landed) haptic("success")
  return landed
}

const clock = {
  now: () => Date.now(),
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}

/**
 * A screen's copy buttons on one "Copied" beat, built once per mount: `copyText(key, text)` puts the
 * text on the clipboard and is true when it landed, and `copied` is the key of the copy that landed
 * until its beat ends.
 */
export function useCopy() {
  const [beat] = useState(() => createCopy({ clock, write }))
  const { copied } = useSyncExternalStore(beat.subscribe, beat.get)
  return { copied: copied?.key, copyText: beat.copy }
}
