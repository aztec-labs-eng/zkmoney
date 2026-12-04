/** Whether the drawn tag is still a draft: drawn, and no passkey on this device opened a wallet. */
export function tagUnpicked(
  drawnOffer: string | undefined,
  entered: object | null | undefined,
): boolean {
  return drawnOffer !== undefined && entered === null
}
