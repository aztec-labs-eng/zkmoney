import type { AUTH_TYPE } from "@obsidion/sdk"

export type WebAuthnData = {
  credentialId: string
  pubkey: string
  secretKey?: string
  authenticatorType?: "platform" | "security-key"
}

export type SignKeyConfig = {
  type: AUTH_TYPE
  webauthnData: WebAuthnData
}

export type AccountState = {
  completeAddress: string
  signKeyConfig: SignKeyConfig
  enteredAt?: number
}

export type Account = {
  name: string
  completeAddress: string
}
