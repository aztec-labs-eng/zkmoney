// Mock for ethers/utils to handle React Native compatibility
// Provides stub implementations without depending on the actual ethers package

// Common utility functions that packages might expect
export const hexlify = (value) => {
  if (typeof value === "string" && value.startsWith("0x")) {
    return value
  }
  if (typeof value === "number") {
    return "0x" + value.toString(16)
  }
  if (value instanceof Uint8Array) {
    return (
      "0x" +
      Array.from(value)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    )
  }
  throw new Error("hexlify not fully implemented in React Native mock")
}

export const arrayify = (value) => {
  if (typeof value === "string" && value.startsWith("0x")) {
    const hex = value.slice(2)
    const bytes = new Uint8Array(hex.length / 2)
    for (let i = 0; i < hex.length; i += 2) {
      bytes[i / 2] = parseInt(hex.substr(i, 2), 16)
    }
    return bytes
  }
  throw new Error("arrayify not fully implemented in React Native mock")
}

export const concat = (arrays) => {
  const totalLength = arrays.reduce((sum, arr) => sum + arr.length, 0)
  const result = new Uint8Array(totalLength)
  let offset = 0
  for (const arr of arrays) {
    result.set(arr, offset)
    offset += arr.length
  }
  return result
}

export const zeroPad = (value, length) => {
  const hex = hexlify(value).slice(2)
  return "0x" + hex.padStart(length * 2, "0")
}

export const isHexString = (value) => {
  return typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value)
}

export const getAddress = (address) => {
  // Basic address validation and checksumming would go here
  if (typeof address === "string" && address.startsWith("0x") && address.length === 42) {
    return address
  }
  throw new Error("Invalid address")
}

export const keccak256 = () => {
  throw new Error("keccak256 not available in React Native - use a proper crypto library")
}

export const sha256 = () => {
  throw new Error("sha256 not available in React Native - use a proper crypto library")
}

export const toUtf8Bytes = (str) => {
  return new TextEncoder().encode(str)
}

export const toUtf8String = (bytes) => {
  return new TextDecoder().decode(bytes)
}

export const formatEther = (wei) => {
  // Simple implementation - divide by 10^18
  return (Number(wei) / 1e18).toString()
}

export const parseEther = (ether) => {
  // Simple implementation - multiply by 10^18
  return (Number(ether) * 1e18).toString()
}

export const formatUnits = (value, decimals = 18) => {
  return (Number(value) / Math.pow(10, decimals)).toString()
}

export const parseUnits = (value, decimals = 18) => {
  return (Number(value) * Math.pow(10, decimals)).toString()
}

export const solidityKeccak256 = () => {
  throw new Error("solidityKeccak256 not available in React Native")
}

export const solidityPack = () => {
  throw new Error("solidityPack not available in React Native")
}

// Mock ABI coder
export const defaultAbiCoder = {
  encode: () => {
    throw new Error("ABI encoding not available in React Native")
  },
  decode: () => {
    throw new Error("ABI decoding not available in React Native")
  },
}

// Mock Interface class
export class Interface {
  constructor() {
    throw new Error("Interface not available in React Native")
  }
}

// For any missing exports, provide stubs
export const getCreate2Address = () => {
  throw new Error("getCreate2Address not available in React Native")
}

export const computeAddress = () => {
  throw new Error("computeAddress not available in React Native")
}

// Default export for compatibility
export default {
  hexlify,
  arrayify,
  concat,
  zeroPad,
  isHexString,
  getAddress,
  keccak256,
  sha256,
  toUtf8Bytes,
  toUtf8String,
  formatEther,
  parseEther,
  formatUnits,
  parseUnits,
  solidityKeccak256,
  solidityPack,
  defaultAbiCoder,
  Interface,
  getCreate2Address,
  computeAddress,
}
