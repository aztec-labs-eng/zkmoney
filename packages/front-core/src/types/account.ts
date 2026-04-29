import { AUTH_TYPE } from "@obsidion/sdk"
import { Transaction } from "./transactions"

export type WebAuthnData = {
  credentialId: string
  pubkey: string
  secretKey?: string
}

export type EcdsaR256Data = {
  publicKeyX: string
  publicKeyY: string
}

export type SignKeyConfig = {
  type: AUTH_TYPE
  webauthnData: WebAuthnData
  ecdsaK256Key: string
  ecdsaR256Data: EcdsaR256Data
  schnorrKey: string
  devKey: string
}

export type AccountState = {
  name: string
  completeAddress: string
  signKeyConfig: SignKeyConfig
  transactions: Transaction[]
}

export type Account = {
  name: string
  completeAddress: string
}

export enum AccountActions {
  CREATE_ACCOUNT = "create_account",
  IMPORT_ACCOUNT = "import_account",
}

export type AddressKind = "aztec-l2" | "ethereum-l1"

export interface AddressEntryAvatar {
  type: "image" | "gradient" | "initials"
  url?: string
  colorHex?: [string, string]
}

export type L1WalletContactProvenance = "deposit-attested" | "saved-recipient"

export interface AddressEntryL1Wallet {
  provider: string
  walletId?: string
  walletName?: string
  imageUrl?: string
  provenance: L1WalletContactProvenance
  lastUsedAt?: number
}

export interface AddressEntry {
  name: string
  address: string
  /** Missing means legacy Aztec L2 contact. */
  addressKind?: AddressKind
  email?: string
  verified?: boolean
  autoAdded?: boolean
  tag?: string
  avatar?: AddressEntryAvatar
  l1Wallet?: AddressEntryL1Wallet
}
