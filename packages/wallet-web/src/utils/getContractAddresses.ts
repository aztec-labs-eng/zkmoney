import { AztecAddress } from "@aztec/aztec.js"

type DeployedContractAddresses = {
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcContract: string
  emailRegistry: string
}

const getContractAddresses = async () => {
  const fpcAddress = AztecAddress.fromString(localStorage.getItem("fpcAddress")!)
  return {
    webauthnModule: "0x213713af899daedef1cc5ca30050c1b163e6b72098cbbbfe70a9958646f95f5a",
    tokens: {
      ETH: "0x2a22e1148e53b77d16c83b890a5f5b6ac8009cf8bff0b74b10393f7c3f0e10fa",
      DAI: "0x00f5c32caebd2ac61459021659f0422bba8406cb2971b5d3c57ea70d371c7354",
      USDC: "0x10c3b8dc16e9a31c1cf3d90eb50f8a2ce535c20fa75e03199a515f43bfe0a897",
    },
    fpcContract: fpcAddress.toString(),
  }
}

// const getContractAddresses = async () => {
//   try {
//     console.log(`Fetching contract addresses from ${SERVER_URL}...`)
//     const response = await fetch(SERVER_URL)

//     if (!response.ok) {
//       throw new Error(`Server responded with status: ${response.status}`)
//     }

//     const data = (await response.json()) as DeployedContractAddresses
//     return data
//   } catch (error) {
//     console.error("Error fetching contract addresses:", error)
//     throw error
//   }
// }

export const getTokenAddresses = async () => {
  const data = await getContractAddresses()
  return data.tokens
}

export const getTokenAddress = async (_symbol: string) => {
  const symbol = _symbol as keyof DeployedContractAddresses["tokens"]
  const data = await getContractAddresses()
  return data.tokens[symbol]
}

export const getWebauthnModuleAddress = async () => {
  const data = await getContractAddresses()
  return data.webauthnModule
}

export const getFpcContractAddress = async () => {
  const data = await getContractAddresses()
  return data.fpcContract
}

export const isProd = () => {
  const pxeURL = getDefaultPXEURL()

  if (pxeURL === "https://pxe.obsidion.xyz") {
    return true
  }

  return false
}
