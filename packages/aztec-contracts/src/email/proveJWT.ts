import { JWT_NONCE_LEN, type JwtInput, prepareJwtFromGoogle, PublicKeyRegistry, JWT_EXPIRATION_TIME } from "@obsidion/kernel"
import { isEqual } from "lodash-es"
import { Base64, Bytes, Hex } from "ox"
import { utils } from "@shield-labs/utils"
import circuit from "../../circuits/zkJWT/target/email_jwt.json" with { type: "json" }
import { Fr, ProofData } from "@aztec/bb.js"


export class proveJwt {
  constructor(readonly publicKeyRegistry = new PublicKeyRegistry()) {}

  //processedJWT is for TESTING
  async proveJwt(jwt1: string, expectedNonce: string, processedJwt?: any) : Promise<{proofData: ProofData | undefined}> {
    let input: JwtInput, subHash, emailHash, email

    console.log("jwt1", jwt1)
    console.log("expectedNonce", expectedNonce)

    if (processedJwt) {
      // Use the provided processed JWT data (for testing)
      input = processedJwt.input
      subHash = processedJwt.subHash
      emailHash = processedJwt.emailHash
      email = processedJwt.email
    } else {
      // Process the JWT normally (for production)
      const result = await prepareJwtFromGoogle(jwt1, this.publicKeyRegistry, true)
      input = result.input
      subHash = result.subHash
      emailHash = result.emailHash
      email = result.email
    }
    //just update the return value for noir, have it different for the aztec contract
    console.log("checking jwt")
    const isValid: boolean = await this.checkJwt(input, expectedNonce)
    if (!isValid) {
      return { proofData: undefined }
    }
    console.log("jwt is valid")

    const circuitInput = {
        ...input,
        email_bytes: Array.from(input.email_bytes),
    }

    console.log("circuitInput", circuitInput)

    const { noir, backend } = await getNoir()
    console.time("generate witness")
    const { witness } = await noir.execute(circuitInput)
    console.timeEnd("generate witness")
    console.time("generate proof")
    const proofData = await backend.generateProof(witness)
    console.timeEnd("generate proof")

    return { proofData }
  }

  async checkJwt(jwt: JwtInput, expectedNonce: string): Promise<boolean> {
    const jwtNonceMatches = isEqual(toNoirNonce(expectedNonce), jwt.jwt_nonce)
    const expirationMargin = Math.min(20 * 60 /*seconds*/, JWT_EXPIRATION_TIME / 2)

    const currentTime = Math.floor((Date.now() - expirationMargin) / 1000)
    const jwtExpiration = jwt.jwt_iat + JWT_EXPIRATION_TIME
    const jwtExpired = jwtExpiration < currentTime

    const isValid = jwtNonceMatches && !jwtExpired

    return isValid
  }

  async verifyProof(proofData: any) {
    const { noir, backend } = await getNoir()
    const proofValid = await backend.verifyProof(proofData)
    return proofValid
  }
  //need to use michaels ts verifier here
}


export const getNoir = utils.lazyValue(async () => {
  const { Noir } = await import("@noir-lang/noir_js")
  //@ts-ignore
  const { UltraPlonkBackend } = await import("@aztec/bb.js")
  const noir = new Noir(circuit as any)
  const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 4
  console.log(`Using ${threads} threads`)
  const backend = new UltraPlonkBackend(circuit.bytecode, { threads })
  return { noir, backend }
})

function toNoirNonce(nonce: string) {
  return utils.arrayPadEnd(Array.from(Bytes.fromString(nonce)), JWT_NONCE_LEN, 0)
}
