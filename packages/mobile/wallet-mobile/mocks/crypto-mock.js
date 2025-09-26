// Mock crypto module for React Native
// This provides Node.js crypto API using React Native's crypto polyfills

// Use the global crypto that's already set up in polyfills.ts
const getGlobalCrypto = () => {
  if (typeof global !== "undefined" && global.crypto) {
    return global.crypto
  }
  if (typeof crypto !== "undefined") {
    return crypto
  }
  throw new Error("No crypto implementation available. Make sure polyfills are loaded.")
}

const randomBytes = (size) => {
  const globalCrypto = getGlobalCrypto()

  if (globalCrypto.randomBytes) {
    // Use the randomBytes function from polyfills.ts if available
    return globalCrypto.randomBytes(size)
  }

  // Fallback to getRandomValues
  const array = new Uint8Array(size)
  globalCrypto.getRandomValues(array)
  return Buffer.from(array)
}

const createHash = (algorithm) => {
  return {
    update: (data) => {
      console.warn(`crypto.createHash('${algorithm}') is mocked in React Native`)
      return {
        digest: (encoding) => {
          // Return a fake hash - this is just for compatibility
          const fakeHash = new Array(32).fill(0).map(() => Math.floor(Math.random() * 256))
          const buffer = Buffer.from(fakeHash)
          return encoding ? buffer.toString(encoding) : buffer
        },
      }
    },
    digest: (encoding) => {
      console.warn(`crypto.createHash('${algorithm}') is mocked in React Native`)
      const fakeHash = new Array(32).fill(0).map(() => Math.floor(Math.random() * 256))
      const buffer = Buffer.from(fakeHash)
      return encoding ? buffer.toString(encoding) : buffer
    },
  }
}

const createHmac = (algorithm, key) => {
  return {
    update: (data) => {
      console.warn(`crypto.createHmac('${algorithm}') is mocked in React Native`)
      return {
        digest: (encoding) => {
          // Return a fake HMAC - this is just for compatibility
          const fakeHmac = new Array(32).fill(0).map(() => Math.floor(Math.random() * 256))
          const buffer = Buffer.from(fakeHmac)
          return encoding ? buffer.toString(encoding) : buffer
        },
      }
    },
    digest: (encoding) => {
      console.warn(`crypto.createHmac('${algorithm}') is mocked in React Native`)
      const fakeHmac = new Array(32).fill(0).map(() => Math.floor(Math.random() * 256))
      const buffer = Buffer.from(fakeHmac)
      return encoding ? buffer.toString(encoding) : buffer
    },
  }
}

const pbkdf2 = (password, salt, iterations, keylen, digest, callback) => {
  console.warn("crypto.pbkdf2 is mocked in React Native")
  const fakeKey = new Array(keylen).fill(0).map(() => Math.floor(Math.random() * 256))
  const buffer = Buffer.from(fakeKey)

  if (callback) {
    setTimeout(() => callback(null, buffer), 0)
  } else {
    return buffer
  }
}

const pbkdf2Sync = (password, salt, iterations, keylen, digest) => {
  console.warn("crypto.pbkdf2Sync is mocked in React Native")
  const fakeKey = new Array(keylen).fill(0).map(() => Math.floor(Math.random() * 256))
  return Buffer.from(fakeKey)
}

const constants = {
  RSA_PKCS1_OAEP_PADDING: 4,
  RSA_PKCS1_PADDING: 1,
  RSA_PKCS1_PSS_PADDING: 6,
  RSA_NO_PADDING: 3,
}

const cryptoMock = {
  randomBytes,
  createHash,
  createHmac,
  pbkdf2,
  pbkdf2Sync,
  constants,

  // Add other commonly used crypto functions as mocks
  randomFillSync: (buffer, offset, size) => {
    const actualOffset = offset || 0
    const actualSize = size || buffer.length - actualOffset
    const randomArray = new Uint8Array(actualSize)
    getGlobalCrypto().getRandomValues(randomArray)
    buffer.set(randomArray, actualOffset)
    return buffer
  },

  randomFill: (buffer, offset, size, callback) => {
    const cb = typeof offset === "function" ? offset : typeof size === "function" ? size : callback
    const actualOffset = typeof offset === "number" ? offset : 0
    const actualSize = typeof size === "number" ? size : buffer.length - actualOffset

    try {
      const randomArray = new Uint8Array(actualSize)
      getGlobalCrypto().getRandomValues(randomArray)
      buffer.set(randomArray, actualOffset)
      if (cb) setTimeout(() => cb(null, buffer), 0)
    } catch (error) {
      if (cb) setTimeout(() => cb(error), 0)
    }
  },
}

// Support both CommonJS and ES modules
module.exports = cryptoMock
module.exports.default = cryptoMock

// Named exports
Object.keys(cryptoMock).forEach((key) => {
  module.exports[key] = cryptoMock[key]
})
