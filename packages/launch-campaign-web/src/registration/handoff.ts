/**
 * The hand-off to the wallet (packages/web-wallet): the campaign owns picking and reserving a name
 * (registration-fee.md Campaign); the wallet owns the deposit + register step, since only it can
 * derive the SIPA (it needs the wallet's own keys, not this app's reservation credential — see
 * `campaignAccount.ts`). Handing off is therefore just a deep link carrying the reserved name to the
 * wallet's signup wizard (`/claim/:handle`, `OnboardingScreen`). `entry=passkey` tells the wizard
 * the user already holds the shared passkey, so it leads with entering (the same passkey re-derives
 * the same account there) rather than creating; the wallet then makes its own `/domain/sign` call —
 * the campaign's reservation only holds the name for the short window
 * (`ACCOUNT_RESERVATION_LEASE_SECONDS`) it takes to get there.
 */

const DEFAULT_WALLET_URL = "http://localhost:5173"

function walletBaseUrl(): string {
  return (import.meta.env.VITE_WALLET_URL || DEFAULT_WALLET_URL).replace(/\/$/, "")
}

/** `/claim/<handle>?entry=passkey` on the wallet's origin — bare tag, matching its route param. */
export function walletHandoffUrl(handle: string): string {
  return `${walletBaseUrl()}/claim/${encodeURIComponent(handle)}?entry=passkey`
}
