import { AUTH_TYPE } from "@obsidion/sdk"
import { Transaction } from "./transactions"

export type WebAuthnData = {
  credentialId: string
  pubkey: string
  secretKey?: string
}

export type SignKeyConfig = {
  type: AUTH_TYPE
  webauthnData: WebAuthnData
  ecdsaKey: string
  schnorrKey: string
  devKey: string
}

export type AccountState = {
  name: string
  completeAddress: string
  salt: string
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

export interface AddressEntry {
  name: string
  address: string
  email?: string
  verified?: boolean
  autoAdded?: boolean
}
