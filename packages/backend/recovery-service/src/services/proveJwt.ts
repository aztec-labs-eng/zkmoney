import { JwtInput, prepareJwtFromGoogle, PublicKeyRegistry } from "@obsidion/kernel"
import { isEqual } from "lodash-es"
import { Base64, Bytes, Hex } from "ox"
import { utils } from "@shield-labs/utils"

const JWT_EXPIRATION_TIME = 60 * 60 // seconds

export class proveJwt {
  constructor(readonly publicKeyRegistry = new PublicKeyRegistry()) {}

  async proveJwt(jwt: string, expectedNonce: string) {
    const { input, subHash, emailHash, email } = await prepareJwtFromGoogle(
      jwt,
      this.publicKeyRegistry,
    )

    const isValid: boolean = await this.checkJwt(input, expectedNonce)
    if (!isValid) {
      return undefined
    }

    const { noir, backend } = await getNoir()
    console.time("generate witness")
    const { witness } = await noir.execute(input)
    console.timeEnd("generate witness")
    console.time("generate proof")
    const { proof } = await backend.generateProof(witness)
    console.timeEnd("generate proof")

    return {
      proof: Bytes.toHex(proof),
      input,
    }
  }

  async checkJwt(jwt: JwtInput, expectedNonce: string): Promise<boolean> {
    const jwtNonceMatches = isEqual(toNoirNonce(expectedNonce), jwt.jwt_nonce)
    const expirationMargin = Math.min(20 * 60 /*seconds*/, JWT_EXPIRATION_TIME / 2)
    const jwtExpired =
      jwt.jwt_iat + JWT_EXPIRATION_TIME < Math.floor((Date.now() - expirationMargin) / 1000)
    return jwtNonceMatches && !jwtExpired
  }
}

const getNoir = utils.lazyValue(async () => {
  const { Noir } = await import("@noir-lang/noir_js")
  const { UltraPlonkBackend } = await import("@aztec/bb.js")
  const noir = new Noir(circuit as any)
  const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 1
  console.log(`Using ${threads} threads`)
  const backend = new UltraPlonkBackend(circuit.bytecode, { threads })
  return { noir, backend }
})

function toNoirNonce(nonce: string) {
  return Array.from(Bytes.fromString(nonce))
}
