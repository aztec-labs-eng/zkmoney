import fetch from "node-fetch"
import fs from "fs"
import path from "path"
import { logger } from "../utils/logger.js"

interface TokenPrice {
  usd: number
  usd_24h_change?: number
}

interface PriceData {
  [symbol: string]: TokenPrice
}

interface StoredPriceData {
  lastUpdated: number
  prices: PriceData
}

// Path for storing price data
const PRICE_DATA_PATH = path.join(process.cwd(), "data", "price-data.json")

// Ensure data directory exists
const ensureDataDir = (): void => {
  const dataDir = path.join(process.cwd(), "data")
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
}

// Initialize price data file if it doesn't exist
const initPriceDataFile = (): void => {
  ensureDataDir()
  if (!fs.existsSync(PRICE_DATA_PATH)) {
    fs.writeFileSync(
      PRICE_DATA_PATH,
      JSON.stringify({
        lastUpdated: 0,
        prices: {
          eth: { usd: 1796.55, usd_24h_change: 0.5 },
        },
      }),
    )
  }
}

// Fetch prices from CoinGecko API
export const fetchPrices = async (): Promise<PriceData | null> => {
  try {
    const apiKey = process.env.COIN_GECKO_API_KEY || ""

    const response = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?vs_currencies=usd&symbols=eth&include_24hr_change=true",
      {
        headers: {
          "accept": "application/json",
          "x-cg-demo-api-key": apiKey,
        },
      },
    )

    if (!response.ok) {
      throw new Error(`Error fetching prices: ${response.statusText}`)
    }

    const data = (await response.json()) as PriceData
    logger.log("Price data from CoinGecko:", data)

    // Save data to file
    initPriceDataFile()
    fs.writeFileSync(
      PRICE_DATA_PATH,
      JSON.stringify({
        lastUpdated: Date.now(),
        prices: data,
      }),
    )

    logger.log("Price data updated successfully:", data)
    return data
  } catch (error) {
    console.error("Error fetching price data:", error)
    return null
  }
}

// Get stored price data
export const getPriceData = (): StoredPriceData => {
  initPriceDataFile()
  try {
    const fileContent = fs.readFileSync(PRICE_DATA_PATH, "utf-8")
    return JSON.parse(fileContent) as StoredPriceData
  } catch (error) {
    console.error("Error reading price data:", error)
    return {
      lastUpdated: 0,
      prices: {
        eth: { usd: 1796.55, usd_24h_change: 0.5 },
      },
    }
  }
}
