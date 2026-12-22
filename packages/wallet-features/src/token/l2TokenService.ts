import type { TokenServices } from "@obsidion/front-core/headless"

export function l2TokenService(
  { tokenServices }: { tokenServices: TokenServices },
  account: Parameters<TokenServices>[0],
  l2Token: string,
) {
  return tokenServices(account, l2Token).ready()
}
