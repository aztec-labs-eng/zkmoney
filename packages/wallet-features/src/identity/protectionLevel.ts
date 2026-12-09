/** How well an account survives losing a passkey: Settings and the sign-up both rate it. */

/** How well an account survives losing a passkey. */
export type ProtectionLevel = "poor" | "good" | "excellent"

export type ProtectionFacts = {
  /** The passkeys installed on the account. */
  passkeys: number
  /**
   * The sign-up passkey lives on one device: its backup-eligible flag is false. Absent where
   * nothing recorded says.
   */
  deviceBound?: boolean
}

/** A second passkey is excellent; one passkey is good where it syncs and poor on one device. */
export const protectionLevel = ({ passkeys, deviceBound }: ProtectionFacts): ProtectionLevel =>
  passkeys > 1 ? "excellent" : deviceBound ? "poor" : "good"
