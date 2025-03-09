export const L1_LOKAL_PRIVATE_kEY =
  "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

export const MNEMONIC = "test test test test test test test test test test test junk"

export const LOCAL_ETH_URL = "http://localhost:8545"

export const ETH_ADDRESS = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
export const DAI_ADDRESS = "0x6b175474e89094c44da98b954eedeac495271d0f"
export const WETH_ADDRESS = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
export const USDC_ADDRESS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"

// https://etherscan.io/address/0x748de14197922c4ae258c7939c7739f3ff1db573
export const impersonatedL1Addr = "0x748dE14197922c4Ae258c7939C7739f3ff1db573"
export const EXPLORER_URL = "https://aztecscan.xyz/tx/"

// TODO: should be a constant and more secure salt
// currently, it's just to derive unique acc addresses even with the same secret key in testing.
export const ACCOUNT_ADDRESS_SALT = 422

// export const getDefaultPXEURL = () => {
//   if (import.meta.env.VITE_PXE_URL) {
//     return import.meta.env.VITE_PXE_URL
//   } else {
//     if (import.meta.env.VITE_ENV === "development") {
//       return "http://localhost:8080/"
//     } else if (import.meta.env.VITE_ENV === "production") {
//       return "https://pxe.obsidion.xyz"
//     } else {
//       throw new Error("Invalid PXE URL environment variable")
//     }
//   }
// }

export const getDefaultPXEURL = () => {
  return "http://localhost:8080/"
}

// export async function getRPID() {
//   return "localhost"
// }
//     return import.meta.env.VITE_RP_ID
//   } else {
//     if (import.meta.env.VITE_ENV === "development") {
//       return "localhost"
//     } else if (import.meta.env.VITE_ENV === "production") {
//       return "obsidion.vercel.app"
//     } else {
//       throw new Error("Invalid RP ID environment variable")
//     }
//   }
// }

export async function getRPID() {
  return "localhost"
}

// export function getWalletURL() {
//   if (import.meta.env.VITE_WALLET_URL) {
//     return import.meta.env.VITE_WALLET_URL
//   } else {
//     if (import.meta.env.VITE_ENV === "development") {
//       return "http://localhost:5173"
//     } else if (import.meta.env.VITE_ENV === "production") {
//       return "https://obsidion.vercel.app"
//     } else {
//       throw new Error("Invalid Wallet URL environment variable")
//     }
//   }
// }

export function getWalletURL() {
  return "http://localhost:5173"
}

export function getIsDevNet() {
  return localStorage.getItem("obsidion_is_devnet") === "true"
}
