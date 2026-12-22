import Head from "@docusaurus/Head"
import { useDoc } from "@docusaurus/plugin-content-docs/client"
import Metadata from "@theme-original/DocItem/Metadata"

export default function MetadataWrapper() {
  const { frontMatter } = useDoc()
  const tabTitle = (frontMatter as { tab_title?: string }).tab_title
  return (
    <>
      <Metadata />
      {tabTitle ? (
        <Head>
          <title>{tabTitle}</title>
          <meta property="og:title" content={tabTitle} />
        </Head>
      ) : null}
    </>
  )
}
