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
    const isIatValid = validateIat(jwt.jwt_iat)

    const isValid = jwtNonceMatches && isIatValid

    return isValid
  }

  async verifyProof(proofData: any) {

    //check the iat
    const iat = proofData.publicInputs[0]
    const isIatValid = await validateIat(iat)

    //validate the jwk_id
    const jwkId = proofData.publicInputs[1]
    if (!jwkId) {
      return false
    }
    const isJwkIdValid = await this.validateJwkId(jwkId)

    // Ensure the proof property is a Uint8Array
    let proofBytes: Uint8Array | undefined
    proofBytes = convertToUint8Array(proofData.proof)
    if (!proofBytes) {
      console.error("Invalid proof format")
      return false
    }

    // Create a proper ProofData-like object
    const reconstructedProofData = {
      proof: proofBytes,
      publicInputs: proofData.publicInputs,
      vkeyHash: proofData.vkeyHash
    }

    const { backend } = await getNoir()
    const proofValid = await backend.verifyProof(reconstructedProofData)
    console.log("proofValid", proofValid)

    const isValid = isIatValid && proofValid && isJwkIdValid

    return isValid
  }
  //need to use michaels ts verifier here

  //validate the jwk_id
  async validateJwkId(jwkId: string) : Promise<boolean> {
    const keys = await this.publicKeyRegistry.getPublicKeys()
    const jwkIds = keys.map((key) => Fr.fromString(key.hash))

    const jwkIdBigInt = BigInt(jwkId)
    
    const jwkIdValid = jwkIds.some(id => {
      const idBigInt = BigInt(id.toString())
      return idBigInt === jwkIdBigInt
    })

    return jwkIdValid
  }
}


export const getNoir = utils.lazyValue(async () => {
  const { Noir } = await import("@noir-lang/noir_js")
  const { UltraHonkBackend } = await import("@aztec/bb.js")
  const noir = new Noir(circuit as any)
  const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 4
  console.log(`Using ${threads} threads`)
  const backend = new UltraHonkBackend(circuit.bytecode, { threads })
  return { noir, backend }
})

function toNoirNonce(nonce: string) {
  return utils.arrayPadEnd(Array.from(Bytes.fromString(nonce)), JWT_NONCE_LEN, 0)
}

function convertToUint8Array(proof: any): Uint8Array | undefined {
  if (proof instanceof Uint8Array) {
    return proof
  }
  
  if (Array.isArray(proof)) {
    return new Uint8Array(proof)
  }
  
  if (typeof proof === 'object' && proof.data) {
    return new Uint8Array(proof.data)
  }
  
  if (typeof proof === 'object' && !Array.isArray(proof)) {
    const keys = Object.keys(proof).filter(key => !isNaN(parseInt(key)))
    if (keys.length > 0) {
      const maxIndex = Math.max(...keys.map(k => parseInt(k)))
      const proofArray = new Array(maxIndex + 1)
      for (let i = 0; i <= maxIndex; i++) {
        proofArray[i] = proof[i.toString()] || 0
      }
      const result = new Uint8Array(proofArray)
      return result
    }
  }
  
  return undefined
}


// Utility function to validate IAT (issued at time) with expiration check
export const validateIat = async (iat: number | string | undefined): Promise<boolean> => {

  if (iat === undefined || iat === null) {
    return false
  }

  let iatNumber: number

  if (typeof iat === 'string') {
    // Handle hex string format from public inputs
    if (iat.startsWith('0x')) {
      iatNumber = parseInt(iat, 16)
    } else {
      iatNumber = parseInt(iat, 10)
    }
  } else {
    iatNumber = iat
  }

  // Check if conversion was successful
  if (isNaN(iatNumber)) {
    return false
  }

  const expirationMargin = Math.min(20 * 60 /*seconds*/, JWT_EXPIRATION_TIME / 2)
  const currentTime = Math.floor((Date.now() - expirationMargin) / 1000)
  const jwtExpiration = iatNumber + JWT_EXPIRATION_TIME
  const jwtExpired = jwtExpiration < currentTime

  return !jwtExpired
}