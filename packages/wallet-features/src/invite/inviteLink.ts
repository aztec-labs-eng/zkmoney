export const inviteLink = (code: string, hostname: string) => {
  const zone = /^wallet\.(.+)$/.exec(hostname)?.[1] ?? "zk.money"
  return `invite.${zone}/${code}`
}
