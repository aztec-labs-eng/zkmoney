import { useState } from "react"
import Clipboard from "@react-native-clipboard/clipboard"

export const useCopyText = () => {
  const [copied, setCopied] = useState(false)

  const copyText = (text: string) => {
    if (!text) return

    Clipboard.setString(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return { copied, copyText }
}
