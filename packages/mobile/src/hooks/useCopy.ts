import * as Clipboard from "expo-clipboard"
import { useCallback, useEffect, useState } from "react"
import { haptic } from "@obsidion/mobile-ds"

/** How long a copy button says it copied. */
export const COPIED_MS = 2000

/**
 * What every copy button does: `copyText` puts the text on the clipboard with the success haptic,
 * and `copied` holds that text for `COPIED_MS`, while the button says it copied.
 */
export function useCopy(): { copied?: string; copyText(text: string): Promise<void> } {
  const [copied, setCopied] = useState<string>()
  useEffect(() => {
    if (copied === undefined) return
    const timer = setTimeout(() => setCopied(undefined), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  const copyText = useCallback(async (text: string) => {
    await Clipboard.setStringAsync(text)
    haptic("success")
    setCopied(text)
  }, [])
  return { copied, copyText }
}
