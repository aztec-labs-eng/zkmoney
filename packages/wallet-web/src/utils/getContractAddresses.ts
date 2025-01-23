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

const SERVER_URL = "https://pxe.obsidion.xyz/contract-addresses"

const getContractAddresses = async () => {
  return {
    webauthnModule: "0x2934fb6a89e1cd2c02ab4e4adcdbed8648ba1c30916d1fc7b3beaa59788dc98a",
    tokens: {
      ETH: "0x26692aac4af5e011aa9722eeb39042da107cb81ac310bcf3c6da91e360b23810",
      DAI: "0x2c7f4feee8468854473606649472d42bb796b8a0799b173143ff239a1037d6f6",
      USDC: "0x2b0f813066a0576d901d10a257e54a805a954efc17f77c747cda0c3485f63c3f",
    },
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

export const getEmailRegistryAddress = async () => {
  const data = await getContractAddresses()
  return data.emailRegistry
}

export const isProd = () => {
  return import.meta.env.VITE_ENV === "production"
}
