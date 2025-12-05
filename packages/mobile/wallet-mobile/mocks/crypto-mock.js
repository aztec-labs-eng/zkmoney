// Native crypto module for React Native
// Uses react-native-quick-crypto for native performance (10-50x faster than pure JS)

// Import native crypto implementation
const QuickCrypto = require("react-native-quick-crypto")

// Re-export all native crypto functions
const {
  randomBytes,
  createHash,
  createHmac,
  pbkdf2,
  pbkdf2Sync,
  randomFillSync,
  randomFill,
  constants,
  // Export other commonly used crypto functions
  createCipheriv,
  createDecipheriv,
  publicEncrypt,
  privateDecrypt,
  generateKeyPairSync,
  sign,
  verify,
} = QuickCrypto

const cryptoMock = {
  randomBytes,
  createHash,
  createHmac,
  pbkdf2,
  pbkdf2Sync,
  randomFillSync,
  randomFill,
  constants,
  createCipheriv,
  createDecipheriv,
  publicEncrypt,
  privateDecrypt,
  generateKeyPairSync,
  sign,
  verify,
}

// Support both CommonJS and ES modules
module.exports = cryptoMock
module.exports.default = cryptoMock

// Named exports
Object.keys(cryptoMock).forEach((key) => {
  module.exports[key] = cryptoMock[key]
})
