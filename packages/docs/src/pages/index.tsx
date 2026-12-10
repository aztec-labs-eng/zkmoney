import { Redirect } from "@docusaurus/router"
import { rootRedirectPath } from "../docsHostRoot"

/**
 * `/` holds no page of its own: it redirects by host. The build knows no host and renders the docs
 * index's redirect.
 */
export default function Home() {
  const hostname = typeof window === "undefined" ? "" : window.location.hostname
  return <Redirect to={rootRedirectPath(hostname)} />
}
