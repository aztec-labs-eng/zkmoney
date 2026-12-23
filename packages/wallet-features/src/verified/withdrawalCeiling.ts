import type { VerifiedRoutes } from "@obsidion/front-core/headless"
import { selectHeldRoute, type CredentialStanding } from "./credential"

/** What decides whether a withdrawal takes the verified ceiling. */
export interface WithdrawalCeilingReads {
  /** The account's credential standing; undefined until it is read. */
  standing: CredentialStanding | undefined
  routes: VerifiedRoutes | null
  /** The portal Main burns from; undefined until it is read. */
  mainPortal: string | undefined
  /** Whether it lands as Main's own coin on Ethereum, with no gas share. */
  direct: boolean
}

/**
 * The most a verified account's withdrawal may debit, base units of Main's token: its tier's limit,
 * the same for a withdrawal as for a deposit. Undefined where the published limit applies.
 */
export function selectWithdrawalCeiling({
  standing,
  routes,
  mainPortal,
  direct,
}: WithdrawalCeilingReads): bigint | undefined {
  const bridge = selectHeldRoute(standing, routes)?.bridge
  if (!direct || !bridge || bridge.portal.toLowerCase() !== mainPortal?.toLowerCase())
    return undefined
  return BigInt(bridge.verification.depositLimit)
}
