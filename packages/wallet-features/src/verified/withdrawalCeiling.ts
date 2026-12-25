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
 * What a credential for `route` makes the limit of Main's direct withdrawals, base units: its tier's.
 * Undefined for the route of another portal than Main's, and until Main's is read.
 */
export const routeCeiling = (
  { bridge }: VerifiedRoutes,
  mainPortal: string | undefined,
): bigint | undefined =>
  bridge.portal.toLowerCase() === mainPortal?.toLowerCase()
    ? BigInt(bridge.verification.depositLimit)
    : undefined

/**
 * The account limit of a verified account's withdrawal, base units of Main's token: its tier's, the
 * same as for a deposit. Undefined where the published limit applies.
 */
export function selectWithdrawalCeiling({
  standing,
  routes,
  mainPortal,
  direct,
}: WithdrawalCeilingReads): bigint | undefined {
  const route = selectHeldRoute(standing, routes)
  return direct && route ? routeCeiling(route, mainPortal) : undefined
}
