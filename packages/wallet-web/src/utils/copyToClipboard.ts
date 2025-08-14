export const copyToClipboard = async (
  text: string | null,
  setIsCopied: (copied: boolean) => void,
) => {
  try {
    if (text === null) return
    await navigator.clipboard.writeText(text)
    setIsCopied(true)
    setTimeout(() => setIsCopied(false), 2000)
  } catch (err) {
    console.error("Failed to copy text: ", err)
  }
}
