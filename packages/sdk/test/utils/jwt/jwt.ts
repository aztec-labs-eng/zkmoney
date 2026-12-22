import crypto from "crypto"
import jwt from "jsonwebtoken"
import fs from "fs"

export interface KeyPair {
  privateKey: string
  publicKey: string
  kid: string
}

export function generateKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicExponent: 0x10001,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  })
  return { privateKey, publicKey }
}

export function publicKeyToJWK(publicKey: string, kid: string) {
  const keyObject = crypto.createPublicKey(publicKey).export({ format: "jwk" })

  return {
    kty: "RSA",
    kid,
    alg: "RS256",
    use: "sig",
    n: keyObject.n,
    e: keyObject.e,
  }
}

export function verifyJwt(token: string, jwks: { keys: crypto.JsonWebKey[] }) {
  try {
    const [headerBase64] = token.split(".") as [string]
    const header = JSON.parse(Buffer.from(headerBase64, "base64url").toString())

    const jwk = jwks.keys.find((key) => key.kid === header.kid)
    if (!jwk) {
      throw new Error("No matching key found in JWKS")
    }

    const publicKey = crypto
      .createPublicKey({
        key: jwk,
        format: "jwk",
      })
      .export({ type: "spki", format: "pem" })

    const decoded = jwt.verify(token, publicKey, {
      algorithms: ["RS256"],
      ignoreExpiration: true,
    })
    console.log("\nJWT Verification: SUCCESS")
    console.log("Decoded JWT payload:", JSON.stringify(decoded, null, 2))
    return decoded
  } catch (error) {
    console.error("\nJWT Verification: FAILED", error)
    throw error
  }
}

export function loadKeyPairs(keyFilePath: string): KeyPair[] {
  console.log("Loading existing keys from", keyFilePath)
  const keyData = JSON.parse(fs.readFileSync(keyFilePath, "utf8"))
  return keyData.keyPairs
}

export function generateKeyPairs(keyFilePath: string, numKeyPairs: number = 2): KeyPair[] {
  const keyPairs: KeyPair[] = []
  console.log(`Generating ${numKeyPairs} new key pairs and saving to ${keyFilePath}`)

  for (let i = 0; i < numKeyPairs; i++) {
    const keyPair = generateKeyPair()
    const kid = crypto.createHash("sha256").update(keyPair.publicKey).digest("hex").slice(0, 16)
    keyPairs.push({
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      kid,
    })
  }

  fs.writeFileSync(keyFilePath, JSON.stringify({ keyPairs }, null, 2), "utf8")
  return keyPairs
}

export function generateJwt(payload: object, keyPair: KeyPair) {
  const token = jwt.sign(payload, keyPair.privateKey, {
    algorithm: "RS256",
    keyid: keyPair.kid,
  })
  return token
}

export function generateJwks(keyPairs: KeyPair[]) {
  return {
    keys: keyPairs.map((keyPair) => publicKeyToJWK(keyPair.publicKey, keyPair.kid)),
  }
}
