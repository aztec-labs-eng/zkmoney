import type { Hex } from "viem"

/**
 * A sign-up's second key as the account's registration installs it: a backup passkey's key,
 * credential id, envelope and recovery pointer, as front-core's `IdentityMap.accountBackupFor`
 * gives them.
 */
export interface SecondKey {
  /** 64 bytes x‖y hex. */
  pubkeyHex: string
  credentialId: Hex
  envelope: Hex
  pointer?: Hex
}

/**
 * The device's passkey map that names `second` as the backup of the account at `l2Address`. The
 * app keeps no other passkey record, so the map holds this one alone.
 */
export const secondKeyMap = (second: SecondKey, l2Address: string): string =>
  JSON.stringify({ l2Address, ...second })

/** The second key `map` names for the account at `l2Address`, as its registration installs it. */
export function secondKeyFor(map: string | null, l2Address: string): SecondKey | undefined {
  if (!map) return undefined
  const { l2Address: address, ...second } = JSON.parse(map) as SecondKey & { l2Address: string }
  return address.toLowerCase() === l2Address.toLowerCase() ? second : undefined
}
