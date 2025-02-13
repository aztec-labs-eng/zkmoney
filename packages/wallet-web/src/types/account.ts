import { CompleteAddress } from "@aztec/circuits.js"
import { Transaction } from "./transactions"

export enum SIGN_KEY_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
}

export type WebAuthnData = {
  credentialId: string
  pubkey: string
}

export type SignKeyConfig = {
  type: SIGN_KEY_TYPE
  webauthnData: WebAuthnData
  ecdsaKey: string
  schnorrKey: string
}

export type AccountState = {
  name: string
  completeAddress: CompleteAddress
  signKeyConfig: SignKeyConfig
  tokens: string[]
  transactions: Transaction[]
}

export type Account = {
  name: string
  completeAddress: CompleteAddress
}

export interface AddressEntry {
  name: string
  address: string
  email?: string
}
