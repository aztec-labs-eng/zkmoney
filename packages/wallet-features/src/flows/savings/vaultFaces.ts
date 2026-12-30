/** A vault as Activity names and draws it: its name, and its coin as the front draws coins, when known. */
export interface VaultFace {
  name: string
  coin?: string
}

/** Each vault's face, by holding id. */
export type VaultFaces = ReadonlyMap<string, VaultFace>
