import Head from "@docusaurus/Head"
import { useDoc } from "@docusaurus/plugin-content-docs/client"
import Metadata from "@theme-original/DocItem/Metadata"

/**
 * A doc's tab title is the page table's, in full, rather than "<title> — zk.money". The head also
 * names the page's markdown copy for agents.
 */
export default function MetadataWrapper() {
  const { frontMatter, metadata } = useDoc()
  const tabTitle = (frontMatter as { tab_title?: string }).tab_title
  return (
    <>
      <Metadata />
      <Head>
        <link
          rel="alternate"
          type="text/markdown"
          href={`${metadata.permalink.replace(/\/$/, "")}.md`}
        />
      </Head>
      {tabTitle ? (
        <Head>
          <title>{tabTitle}</title>
          <meta property="og:title" content={tabTitle} />
        </Head>
      ) : null}
    </>
  )
}
