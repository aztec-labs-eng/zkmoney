import { prfSalts } from "@obsidion/passkey-web"

/**
 * What the app asks a passkey with. The build writes it beside the page as `passkey.json`, which
 * the app reads itself (internal-docs/mobile/README.md, "Signing in").
 */
export interface PasskeyRequest {
  /** The domain the build's passkeys belong to. */
  rpId: string
  /** The wallet's two PRF salts as bytes, each named by the slot a passkey answers it in. */
  prfFirstSalt: number[]
  prfSecondSalt: number[]
}

export async function passkeyRequest(rpId: string): Promise<PasskeyRequest> {
  const { prfFirstSalt, prfSecondSalt } = await prfSalts()
  return { rpId, prfFirstSalt: Array.from(prfFirstSalt), prfSecondSalt: Array.from(prfSecondSalt) }
}
