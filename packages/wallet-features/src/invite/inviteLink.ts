/** The invite host beside the wallet at `hostname`: `wallet.<zone>` invites at `invite.<zone>`.
 * Anywhere else (a preview, a dev server) names production's. */
export const inviteLink = (code: string, hostname: string) => {
  const zone = /^wallet\.(.+)$/.exec(hostname)?.[1] ?? "zk.money"
  return `invite.${zone}/${code}`
}
