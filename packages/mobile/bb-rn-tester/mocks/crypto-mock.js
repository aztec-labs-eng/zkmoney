const QuickCrypto = require("react-native-quick-crypto")

const {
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

module.exports = cryptoMock
module.exports.default = cryptoMock

Object.keys(cryptoMock).forEach((key) => {
  module.exports[key] = cryptoMock[key]
})
