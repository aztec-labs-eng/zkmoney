import { useState } from "react"
import * as Clipboard from "expo-clipboard"

export const useCopyText = () => {
  const [copied, setCopied] = useState(false)

  const copyText = async (text: string) => {
    if (!text) return

    await Clipboard.setStringAsync(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return { copied, copyText }
}
