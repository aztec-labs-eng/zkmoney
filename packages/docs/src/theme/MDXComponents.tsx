import useBrokenLinks from "@docusaurus/useBrokenLinks"
import MDXComponents from "@theme-original/MDXComponents"
import type { ComponentProps } from "react"

/**
 * The pages name their link targets with `<span id="...">`. Each one is registered with the
 * build's anchor check, which otherwise knows only heading ids.
 */
function Span(props: ComponentProps<"span">) {
  const brokenLinks = useBrokenLinks()
  if (props.id) brokenLinks.collectAnchor(props.id)
  return <span {...props} />
}

export default { ...MDXComponents, span: Span }
