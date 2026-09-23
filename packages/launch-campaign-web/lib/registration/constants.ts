/**
 * How long the claim server holds a reserved tag from its first reserve
 * (account-service ACCOUNT_RESERVATION_HOLD_SECONDS). The reserve proxy stamps the reservation end
 * from it when the claim server reports no hold, and the client quotes it; the claim server stays
 * the authority on any single name.
 */
export const RESERVATION_HOLD_DAYS = 7
