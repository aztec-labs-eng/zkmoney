import { JwtInput } from "@obsidion/kernel"
import { Transaction } from "./transactions"
import { AztecAddress } from "@aztec/aztec.js"

export enum SIGN_KEY_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
  DEV = 5,
}

export interface EmailParams {
  emailRegistryAddr: AztecAddress
  processedJwt: JwtInput
}

export interface HashParams {
  preEmailHash: bigint
  subHash: bigint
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
  devKey: string
}

export type AccountState = {
  name: string
  completeAddress: string
  signKeyConfig: SignKeyConfig
  tokens: string[]
  transactions: Transaction[]
  activated: boolean
}

export type Account = {
  name: string
  completeAddress: string
  activated: boolean
}

export interface AddressEntry {
  name: string
  address: string
  email?: string
  verified?: boolean
}
