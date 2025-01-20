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
  try {
    console.log(`Fetching contract addresses from ${SERVER_URL}...`)
    const response = await fetch(SERVER_URL)

    if (!response.ok) {
      throw new Error(`Server responded with status: ${response.status}`)
    }

    const data = (await response.json()) as DeployedContractAddresses
    return data
  } catch (error) {
    console.error("Error fetching contract addresses:", error)
    throw error
  }
}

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
