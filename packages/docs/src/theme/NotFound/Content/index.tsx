import Head from "@docusaurus/Head"
import useDocusaurusContext from "@docusaurus/useDocusaurusContext"
import clsx from "clsx"

/**
 * The page for any path the site does not serve. Its noindex is in the markup, so a crawler that
 * never runs the app still sees it.
 */
export default function NotFoundContent({ className }: { className?: string }) {
  const { siteConfig } = useDocusaurusContext()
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
            <a className="dlw-link" href={String(siteConfig.customFields?.downloadHref ?? "/")}>
              Download zk.money Desktop
            </a>
          </p>
        </div>
      </div>
    </main>
  )
}
