import express from "express"
import type { Express } from "express"
import dotenv from "dotenv"
import cors from "cors"
import recoverRouter from "./src/routes/recover.js"

// rsync -av --exclude='.git' --exclude='node_modules'  --exclude='data' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./email-registry/ ubuntu@18.143.122.241:/home/ubuntu/email-registry/

dotenv.config()

const app: Express = express()
const PORT = process.env.PORT || 5001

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
app.use("/", recoverRouter)

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "healthy", timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
  console.log(`🚀 Recovery Service running on http://localhost:${PORT}`)
})

export default app
