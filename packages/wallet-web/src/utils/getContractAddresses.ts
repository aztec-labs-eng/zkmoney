type DeployedContractAddresses = {
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
}

const SERVER_URL = "https://pxe.obsidion.xyz/contract-addresses"

const getContractAddresses = async () => {
  return {
    tokens: {
      ETH: "0x18530d5706403dba77b17f97890207f32e30839476a5044341426e9b3c1d6c04",
      DAI: "0x18974369d0d6d86aca80915b275b4b158f1627753fae0dd713df6a87270c30ee",
      USDC: "0x201a15e933c58a3640b18623c9e5b996142c7dcea23fca9a9db38dafadd94925",
    },
    webauthnModule: "0x2805625e038b56bbf734a2bbd4bdd2f45e573416e7c8203a0dc423504f5a666e",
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

export const isProd = () => {
  return import.meta.env.VITE_ENV === "production"
}
