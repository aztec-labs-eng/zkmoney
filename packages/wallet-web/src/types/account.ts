import { JwtInput } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/aztec.js"

export interface EmailParams {
  emailRegistryAddr: AztecAddress
  processedJwt: JwtInput
}

export interface HashParams {
  preEmailHash: bigint
  subHash: bigint
}

export type AccountTotalBalanceValues = {
  totalCryptoUSD: number
  totalPublicUSD: number
  totalPrivateUSD: number
}
