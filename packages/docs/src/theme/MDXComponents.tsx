import useBrokenLinks from "@docusaurus/useBrokenLinks"
import MDXComponents from "@theme-original/MDXComponents"
import type { ComponentProps } from "react"
import { EnclaveImages } from "../EnclaveImagesTable"

type DivProps = ComponentProps<"div"> & { "data-enclave-images"?: string }

/** A page asks for the live enclave-images table with an empty `<div data-enclave-images>`. */
function Div(props: DivProps) {
  if (props["data-enclave-images"] !== undefined) {
    return (
      <div data-enclave-images="">
        <EnclaveImages />
      </div>
    )
  }
  return <div {...props} />
}

/**
 * The pages name their link targets with `<span id="...">`. Each one is registered with the
 * build's anchor check, which otherwise knows only heading ids.
 */
function Span(props: ComponentProps<"span">) {
  const brokenLinks = useBrokenLinks()
  if (props.id) brokenLinks.collectAnchor(props.id)
  return <span {...props} />
}

export default { ...MDXComponents, div: Div, span: Span }
