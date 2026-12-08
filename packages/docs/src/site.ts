/**
 * Where each half of the site is served. One deploy answers both hosts, and `/` is a different page
 * on each: the download page on the download host, the docs index on the docs host. So each page's
 * canonical link names its own host.
 */
export const SITE_ORIGIN = "https://docs.zk.money"
export const DOWNLOAD_ORIGIN = "https://download.zk.money"

export const HOME_TITLE = "Download zk.money Desktop"
export const HOME_DESCRIPTION =
  "Run the zk.money wallet on your own computer. Same passkey, same accounts — reachable even if " +
  "the zk.money website is unavailable."
