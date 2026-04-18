import express from "express"
import type { Express } from "express"
import cors from "cors"
import paylinkRouter from "./src/routes/paylink.js"
import dotenv from "dotenv"
import { Network } from "@obsidion/sdk"
dotenv.config()

const app: Express = express()
const PORT = process.env.PORT || 5020

app.use(
  cors({
    credentials: true,
    origin: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  }),
)

// Set additional headers for Private Network requests
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Private-Network", "true")
  next()
})

app.use(express.json())

app.use("/paylink", paylinkRouter)

app.listen(PORT, () => {
  console.log(
    `Paylink Storage Service is running on port ${PORT} (network: ${
      process.env.NETWORK || Network.SANDBOX
    })`,
  )
})

export default app
