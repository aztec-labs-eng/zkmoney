// Mock for problematic Aztec contract artifacts that cause class inheritance errors in Expo Go
// This handles modules like slashing_proposer.js, rollup.js, registry.js, etc.

// Create a safe mock class that doesn't cause inheritance issues
class MockAztecContract {
  constructor(...args) {
    console.log(`[MockAztecContract] Created with args:`, args)
    this.args = args
    this.methods = new Proxy(
      {},
      {
        get: () => () => Promise.resolve(null),
      },
    )
  }

  // Mock common contract methods
  static at(address, artifact, wallet) {
    return new MockAztecContract(address, artifact, wallet)
  }

  static deploy(...args) {
    return {
      send: () =>
        Promise.resolve({
          contract: new MockAztecContract(...args),
          txHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
        }),
    }
  }

  withWallet(wallet) {
    return new MockAztecContract(this.args[0], this.args[1], wallet)
  }
}

// Mock class for contract artifacts
class MockContractArtifact {
  constructor(name = "MockContract") {
    this.name = name
    this.functions = []
    this.outputs = {}
    this.storageLayout = {}
  }
}

// Mock factory functions
const createMockContract = (name) => {
  return class extends MockAztecContract {
    constructor(...args) {
      super(...args)
      this.contractName = name
    }
  }
}

// Export various mock patterns that might be needed
module.exports = {
  // Default export as a class
  default: MockAztecContract,

  // Named exports for different contract types
  MockAztecContract,
  MockContractArtifact,
  createMockContract,

  // Common contract names that might be imported
  SlashingProposer: createMockContract("SlashingProposer"),
  Rollup: createMockContract("Rollup"),
  Registry: createMockContract("Registry"),
  ProtocolContract: createMockContract("ProtocolContract"),
  L1Contract: createMockContract("L1Contract"),

  // Mock artifact exports
  SlashingProposerArtifact: new MockContractArtifact("SlashingProposer"),
  RollupArtifact: new MockContractArtifact("Rollup"),
  RegistryArtifact: new MockContractArtifact("Registry"),

  // Mock deployment functions
  deploySlashingProposer: (...args) => MockAztecContract.deploy(...args),
  deployRollup: (...args) => MockAztecContract.deploy(...args),
  deployRegistry: (...args) => MockAztecContract.deploy(...args),

  // Mock utility functions
  getContract: (address, artifact, wallet) => MockAztecContract.at(address, artifact, wallet),
  createContract: (name) => createMockContract(name),
}

// Also support CommonJS and ES modules
if (typeof exports !== "undefined") {
  Object.assign(exports, module.exports)
}

// Support for direct class extension (this was likely causing the original error)
const MockBase = class {
  constructor() {
    // Safe constructor that doesn't cause inheritance issues
  }
}

// Export as both default and named for maximum compatibility
module.exports.MockBase = MockBase
module.exports.default = module.exports.default || MockAztecContract

// Prevent the "Class extends value #<Object> is not a constructor or null" error
Object.setPrototypeOf(module.exports, Function.prototype)
Object.setPrototypeOf(MockAztecContract, Function.prototype)
Object.setPrototypeOf(MockBase, Function.prototype)
