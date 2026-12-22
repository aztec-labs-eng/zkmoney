import { Redirect } from "@docusaurus/router"
import { rootRedirectPath } from "../docsHostRoot"

export default function Home() {
  const hostname = typeof window === "undefined" ? "" : window.location.hostname
  return <Redirect to={rootRedirectPath(hostname)} />
}
