import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import bridgeRouter from "./src/routes/bridge.js"
import { logger } from "@obsidion/sdk"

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

// Routes
app.use("/fees/api/bridge", bridgeRouter)

// Health check
app.get("/fees/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
  logger.log(`Fees service running on port ${PORT}`)
})

export default app
