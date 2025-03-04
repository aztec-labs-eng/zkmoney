import fetch from "node-fetch"

type DeployedContractAddresses = {
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
}

// const SERVER_URL = "http://localhost:8081/contract-addresses";
const SERVER_URL = "http://localhost:8081"
// const SERVER_URL = "https://pxe.obsidion.xyz/contract-addresses";

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./client/example.ts

async function fetchWebauthnModuleAddress() {
  try {
    console.log(`Fetching contract addresses from ${SERVER_URL}...`)

    // Fetch the address from the server
    const response = await fetch(SERVER_URL)

    if (!response.ok) {
      throw new Error(`Server responded with status: ${response.status}`)
    }

    const data = (await response.json()) as DeployedContractAddresses

    // Log the address
    if (data) {
      console.log("Contract addresses:", data)
    } else {
      console.error("Error: Address not found in server response.")
    }
  } catch (error: any) {
    console.error("Error fetching address:", error.message)
  }
}

fetchWebauthnModuleAddress()
