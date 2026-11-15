export default {
  title: "Account protection",
  levels: { poor: "Poor", good: "Good", excellent: "Excellent" },
  poor: "Your only passkey is on this security key. Lose it and you lose your account.",
  // Proposed copy, pending review: a device-bound passkey that isn't a security key, such as
  // Windows Hello.
  poorDevice:
    "Your only passkey is on this computer. Reset it or switch computers and you lose your account.",
  good: "Your passkey syncs across your devices. If you lose access to {manager}, you lose access to your account.",
  // Proposed copy, pending review: a synced passkey whose manager this browser didn't record.
  goodUnknown:
    "Your passkey syncs across your devices. If you lose access to your password manager, you lose access to your account.",
  excellent:
    "You have {count} passkeys. If you lose one, use the other. Each needs your face or fingerprint to use.",
} as const
