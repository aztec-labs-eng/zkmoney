import { type AztecAddress } from "@aztec/aztec.js"
import { JwtInput } from "../../email/utils.js"

export enum AUTH_TYPE {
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
