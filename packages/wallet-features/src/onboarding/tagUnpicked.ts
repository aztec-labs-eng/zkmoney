export function tagUnpicked(
  drawnOffer: string | undefined,
  entered: object | null | undefined,
): boolean {
  return drawnOffer !== undefined && entered === null
}
