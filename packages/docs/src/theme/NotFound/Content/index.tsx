import Head from "@docusaurus/Head"
import Link from "@docusaurus/Link"
import clsx from "clsx"

/**
 * The page for any path the site does not serve. Its noindex is in the markup, so a crawler that
 * never runs the app still sees it.
 */
export default function NotFoundContent({ className }: { className?: string }) {
  return (
    <main className={clsx("container margin-vert--xl", className)}>
      <Head>
        <title>Page not found — zk.money</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className="row">
        <div className="col col--6 col--offset-3">
          <h1>Page not found</h1>
          <p>This page does not exist.</p>
          <p>
            <Link className="not-found-link" to="/docs">
              Read the zk.money documentation
            </Link>
          </p>
        </div>
      </div>
    </main>
  )
}
