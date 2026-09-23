/** Public account binding for a ticket signup interrupted before its registration was saved. */
export interface TicketSignupAccount {
  credentialId: string
  l2Address: string
}

const keyFor = (rpId: string, paylinkId: string) =>
  `obsidion.ticket-signup.account:${rpId}:${paylinkId}`

/** Only an account explicitly created for this ticket may be recovered by a new wizard. */
export function loadTicketSignupAccount(
  rpId: string,
  paylinkId: string,
): TicketSignupAccount | null {
  const raw = localStorage.getItem(keyFor(rpId, paylinkId))
  if (raw === null) return null
  try {
    const record = JSON.parse(raw) as TicketSignupAccount
    if (
      typeof record.credentialId !== "string" ||
      record.credentialId.length === 0 ||
      !/^0x[0-9a-fA-F]{64}$/.test(record.l2Address)
    )
      throw new Error("invalid account binding")
    return { credentialId: record.credentialId, l2Address: record.l2Address }
  } catch {
    throw new Error(
      "This payment already has a signup whose account could not be read. Sign in to that account to continue.",
    )
  }
}

/** Retained when the wizard closes: a redemption may already have bound the ticket to this account. */
export function saveTicketSignupAccount(
  rpId: string,
  paylinkId: string,
  account: TicketSignupAccount,
): void {
  localStorage.setItem(keyFor(rpId, paylinkId), JSON.stringify(account))
}
