import express from "express"
import type { Express } from "express"
import cors from "cors"
import paylinkRouter from "./src/routes/paylink.js"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import dotenv from "dotenv"
dotenv.config()

const app: Express = express()
// Trust exactly one proxy hop (CloudFront) so express-rate-limit reads the
// real client IP from X-Forwarded-For instead of the CF edge address. Value
// of 1 (not `true`) prevents downstream callers from spoofing the header.
app.set("trust proxy", 1)
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.paylinkStorage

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

// Liveness probe.
app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "paylink-storage", network: process.env.NETWORK ?? "sandbox" })
})

app.use("/paylink", paylinkRouter)

app.listen(PORT, () => {
  console.log(
    `Paylink Storage Service is running on port ${PORT} (network: ${
      process.env.NETWORK || "sandbox"
    })`,
  )
})

export default app
