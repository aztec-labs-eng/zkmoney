/**
 * The tier a page is served on, as its apex: zk.money from zk.money or www.zk.money, and
 * staging.zk.money from staging.zk.money. Any other host, such as localhost, reads prod.
 */
export function tierApex(hostname: string): string {
  const apex = hostname.replace(/^www\./, "")
  return apex === "zk.money" || apex.endsWith(".zk.money") ? apex : "zk.money"
}
