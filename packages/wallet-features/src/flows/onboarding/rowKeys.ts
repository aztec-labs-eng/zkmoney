import {
  installedCredentials,
  type AccountPasskeys,
  type RememberedAccount,
  type SignInKey,
  type SignInKeyChoice,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import type { SignInHints } from "./oxideOnboarding"

export type Found = {
  tag: string
  l2Address?: string
  hints: SignInHints
  moreKeys?: boolean
  keys?: KeyOption[]
}

export type KeyOption = SignInKeyChoice & { target: Found }

export type AccountFound = Found & { hints: AccountPasskeys }

export const recordTarget = (
  { tag, l2Address }: Pick<Found, "tag" | "l2Address">,
  credentialId: string,
): Found => ({ tag, l2Address, hints: { credentialId, chosen: true } })

export function keyOptions(
  platform: Pick<WalletPlatform, "passkey" | "identityMap">,
  map: string | null,
  found: AccountFound,
  recorded?: readonly SignInKey[],
): KeyOption[] | undefined {
  const installed = installedCredentials(found.hints.keys)
  const choices = platform.passkey.keyChoices(
    installed.map(({ credentialId, backup, key }) => {
      const known = platform.identityMap.authenticatorFor(map, key.pubkeyHex)
      return { credentialId, backup, aaguid: known?.prfAaguid, usedAt: known?.usedAt }
    }),
  )
  return choices?.map((choice) => {
    const { credentialId } = choice
    const target = recorded?.some((r) => r.credentialId === credentialId)
      ? recordTarget(found, credentialId)
      : { ...found, keys: undefined, hints: { ...found.hints, chosen: credentialId } }
    return { ...choice, target }
  })
}

export function oneRowPerWallet(
  rows: RememberedAccount[],
  keyCount: (row: RememberedAccount) => number,
): RememberedAccount[] {
  const kept = new Map<string, { row: RememberedAccount; keys: number }>()
  for (const row of rows) {
    const address = row.l2Address.toLowerCase()
    const keys = keyCount(row)
    const held = kept.get(address)
    if (!held || keys > held.keys || (keys === held.keys && held.row.backup && !row.backup)) {
      kept.set(address, { row, keys })
    }
  }
  return rows.filter((row) => kept.get(row.l2Address.toLowerCase())?.row === row)
}
