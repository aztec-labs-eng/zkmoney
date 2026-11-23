import type { TokenServices } from "@obsidion/front-core/headless"

/** The service of one L2 token for one account, shared by every reader. */
export function l2TokenService(
  { tokenServices }: { tokenServices: TokenServices },
  account: Parameters<TokenServices>[0],
  l2Token: string,
) {
  return tokenServices(account, l2Token).ready()
}
