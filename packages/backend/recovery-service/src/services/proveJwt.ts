import { type JwtInput, prepareJwtFromGoogle, PublicKeyRegistry } from "@obsidion/kernel"
import { isEqual } from "lodash-es"
import { Base64, Bytes, Hex } from "ox"
import { utils } from "@shield-labs/utils"
import circuit from "../noir/target/email_jwt.json"

const JWT_EXPIRATION_TIME = 60 * 60 // seconds

export class proveJwt {
  constructor(readonly publicKeyRegistry = new PublicKeyRegistry()) {}

  //processedJWT is for TESTING
  async proveJwt(jwt1: string, expectedNonce: string, processedJwt?: any) {
    let input, subHash, emailHash, email

    if (processedJwt) {
      // Use the provided processed JWT data (for testing)
      input = processedJwt.input
      subHash = processedJwt.subHash
      emailHash = processedJwt.emailHash
      email = processedJwt.email
    } else {
      // Process the JWT normally (for production)
      const result = await prepareJwtFromGoogle(jwt1, this.publicKeyRegistry)
      input = result.input
      subHash = result.subHash
      emailHash = result.emailHash
      email = result.email
    }

    // const isValid: boolean = await this.checkJwt(input, expectedNonce)
    // if (!isValid) {
    //   return undefined
    // }

    const circuitInput = {
      jwt: {
        ...input,
        email_bytes: Object.values(input.email_bytes),
      },
    }

    console.log("circuitInput", circuitInput)

    const { noir, backend } = await getNoir()
    console.time("generate witness")
    const { witness } = await noir.execute(circuitInput)
    console.timeEnd("generate witness")
    console.time("generate proof")
    const proofData = await backend.generateProof(witness)
    console.timeEnd("generate proof")

    const proofValid = await backend.verifyProof(proofData)
    console.log("proofValid", proofValid)
    if (!proofValid) {
      return undefined
    }

    return proofValid
  }

  async checkJwt(jwt: JwtInput, expectedNonce: string): Promise<boolean> {
    const jwtNonceMatches = isEqual(toNoirNonce(expectedNonce), jwt.jwt_nonce)
    const expirationMargin = Math.min(20 * 60 /*seconds*/, JWT_EXPIRATION_TIME / 2)
    const jwtExpired =
      jwt.jwt_iat + JWT_EXPIRATION_TIME < Math.floor((Date.now() - expirationMargin) / 1000)
    return jwtNonceMatches && !jwtExpired
  }

  //need to use michaels ts verifier here
}

const getNoir = utils.lazyValue(async () => {
  const { Noir } = await import("@noir-lang/noir_js")
  //@ts-ignore
  const { UltraPlonkBackend } = await import("@aztec/bb.js")
  const noir = new Noir(circuit as any)
  const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 8
  console.log(`Using ${threads} threads`)
  const backend = new UltraPlonkBackend(circuit.bytecode, { threads })
  return { noir, backend }
})

function toNoirNonce(nonce: string) {
  return Array.from(Bytes.fromString(nonce))
}
