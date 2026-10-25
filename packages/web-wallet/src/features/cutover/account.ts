import { loadWalletIdentity } from "../identity/walletIdentity"
import type { CutoverAccount } from "./parts"

/** The tag pill's account; none for an account without a tag. */
export function cutoverAccount(): CutoverAccount | undefined {
  const tag = loadWalletIdentity()?.handle
  return tag ? { tag } : undefined
}
