export const DOMAIN_SEPARATORS: Readonly<Record<string, number>> = {
  "pending-store": 0x70535443,
  "xmtp-store": 0x584d5453,
  "zkjwt-store": 0x7a4a5753,
}

export type KnownDerivedKeyDomain = keyof typeof DOMAIN_SEPARATORS
