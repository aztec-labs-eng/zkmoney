// Mock file for contractService/utils to avoid dynamic import issues in React Native web
// This is used when useHardcodedArtifact is false, so these functions won't be called

const isContractArtifact = (obj) => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

const getHardcodedArtifact = async (contract, options) => {
  // Return null since we're not using hardcoded artifacts
  return null
}

module.exports = {
  isContractArtifact,
  getHardcodedArtifact,
}

// Named exports for ES modules
module.exports.isContractArtifact = isContractArtifact
module.exports.getHardcodedArtifact = getHardcodedArtifact
