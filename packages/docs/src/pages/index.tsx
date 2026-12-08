import Head from "@docusaurus/Head"
import Layout from "@theme/Layout"
import { DownloadPage } from "../DownloadPage"
import { DOWNLOAD_ORIGIN, HOME_DESCRIPTION, HOME_TITLE } from "../site"

export default function Home() {
  return (
    <Layout description={HOME_DESCRIPTION}>
      <Head>
        <title>{HOME_TITLE}</title>
        <meta property="og:title" content={HOME_TITLE} />
        <link rel="canonical" href={`${DOWNLOAD_ORIGIN}/`} />
        <meta property="og:url" content={`${DOWNLOAD_ORIGIN}/`} />
      </Head>
      <DownloadPage />
    </Layout>
  )
}
