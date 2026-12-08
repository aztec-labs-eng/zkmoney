import { Redirect } from "@docusaurus/router"

/** The docs index is the home page, so `/` only leads there. */
export default function Home() {
  return <Redirect to="/docs" />
}
