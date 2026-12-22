import path from "path"
import {
  generateJwt,
  generateJwks,
  verifyJwt,
  type KeyPair,
  loadKeyPairs,
  generateKeyPairs,
} from "../utils/jwt/jwt.js"
import fs from "fs"

const jwt = {
  iat: 1740588000,
  nbf: 1740587700,
  exp: 2056677414,
  azp: "123456789-abc123.apps.googleusercontent.com",
  nonce: "42",
  picture: "https://obsidion.xyz/obsidion-logo.png",
  jti: "abcdef123456789abcdef123456789abcdef1234",
  iss: "https://accounts.google.com",
  email_verified: true,
  sub: "123456789",
  aud: "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com",
  email: "johnny@obsidion.xyz",
  name: "Johnny Silverhand",
  family_name: "Silverhand",
  given_name: "Johnny",
}

const keyFilePath = path.join(__dirname, "jwks.json")

const NUM_KEY_PAIRS = 2

let keyPairs: KeyPair[] = []
if (fs.existsSync(keyFilePath)) {
  keyPairs = loadKeyPairs(keyFilePath)
} else {
  keyPairs = generateKeyPairs(keyFilePath, NUM_KEY_PAIRS)
}

const signingKeyPair = keyPairs[0]!

const token = generateJwt(jwt, signingKeyPair)

const jwks = generateJwks(keyPairs)

console.log("JWT Token:\n", token)
console.log("\nJWKS:\n", JSON.stringify(jwks, null, 2))

keyPairs.forEach((keyPair: KeyPair, index: number) => {
  console.log(`\nKey Pair ${index + 1}:`)
  console.log(`  Kid: ${keyPair.kid}`)
  console.log(`  Public Key (PEM):\n${keyPair.publicKey}`)
  console.log(`  Private Key (PEM):\n${keyPair.privateKey}`)
})

verifyJwt(token, jwks)
