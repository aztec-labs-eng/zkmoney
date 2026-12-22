import useBrokenLinks from "@docusaurus/useBrokenLinks"
import MDXComponents from "@theme-original/MDXComponents"
import type { ComponentProps } from "react"

function Span(props: ComponentProps<"span">) {
  const brokenLinks = useBrokenLinks()
  if (props.id) brokenLinks.collectAnchor(props.id)
  return <span {...props} />
}

export default { ...MDXComponents, span: Span }
