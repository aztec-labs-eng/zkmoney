import { useDoc } from "@docusaurus/plugin-content-docs/client"
import type { WrapperProps } from "@docusaurus/types"
import Content from "@theme-original/DocItem/Content"
import type ContentType from "@theme/DocItem/Content"
import { useState } from "react"

type Props = WrapperProps<typeof ContentType>

/** Every page offers its own markdown, to paste into an AI assistant or read as plain text. */
export default function ContentWrapper(props: Props) {
  const href = `${useDoc().metadata.permalink.replace(/\/$/, "")}.md`
  return (
    <>
      <MarkdownActions href={href} />
      <Content {...props} />
    </>
  )
}

function MarkdownActions({ href }: { href: string }) {
  const [label, setLabel] = useState("Copy as Markdown")

  async function copy() {
    try {
      const response = await fetch(href)
      if (!response.ok) throw new Error(`${response.status}`)
      await navigator.clipboard.writeText(await response.text())
      setLabel("Copied")
    } catch {
      setLabel("Could not copy")
    }
    setTimeout(() => setLabel("Copy as Markdown"), 2000)
  }

  return (
    <div className="dlw-markdown-actions">
      <button type="button" onClick={copy}>
        {label}
      </button>
      <a href={href}>View as Markdown</a>
    </div>
  )
}
