export function tierApex(hostname: string): string {
  const apex = hostname.replace(/^www\./, "")
  return apex === "zk.money" || apex.endsWith(".zk.money") ? apex : "zk.money"
}
