import { type AztecAddress } from "@aztec/aztec.js"
import { JwtInput } from "../../email/utils.js"

export interface EmailParams {
  emailRegistryAddr: AztecAddress
  processedJwt: JwtInput
}
