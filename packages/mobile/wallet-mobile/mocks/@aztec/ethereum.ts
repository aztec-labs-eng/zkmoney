/**
 * Mock for @aztec/ethereum package
 * This package contains Node.js-specific L1 contract deployment code
 * that uses fs/promises and other Node.js APIs not available in React Native.
 *
 * This mock prevents bundling errors while throwing runtime errors if actually used.
 */

const throwNotSupported = (name: string) => {
  throw new Error(
    `@aztec/ethereum/${name} is not supported in React Native. ` +
      `This package contains Node.js-specific L1 deployment functionality.`,
  )
}

// Export common functions/classes that might be imported
export const deployL1Contracts = (...args: any[]) => throwNotSupported("deployL1Contracts")
export const deployL1Contract = (...args: any[]) => throwNotSupported("deployL1Contract")
export const getL1ContractAddresses = (...args: any[]) =>
  throwNotSupported("getL1ContractAddresses")

// Default export
export default new Proxy(
  {},
  {
    get: (target, prop) => {
      return (...args: any[]) => throwNotSupported(String(prop))
    },
  },
)
