export type ProtectionLevel = "poor" | "good" | "excellent"

export type ProtectionFacts = {
  passkeys: number
  deviceBound?: boolean
}

export const protectionLevel = ({ passkeys, deviceBound }: ProtectionFacts): ProtectionLevel =>
  passkeys > 1 ? "excellent" : deviceBound ? "poor" : "good"
