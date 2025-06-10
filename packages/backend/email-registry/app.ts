import express from "express"
import type { Express } from "express"
import dotenv from "dotenv"
import cors from "cors"
import cron from "node-cron"
import googlePubKeyRouter from "./src/routes/googlePubKey.js"
import emailRegistryRouter from "./src/routes/emailRegistry.js"
import priceRouter from "./src/routes/priceRouter.js"
import mailgunRouter from "./src/routes/mailgun.js"
import { fetchPrices } from "./src/services/priceService.js"

// rsync -av --exclude='.git' --exclude='node_modules'  --exclude='data' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./email-registry/ ubuntu@18.143.122.241:/home/ubuntu/email-registry/

dotenv.config()

const app: Express = express()
const PORT = process.env.PORT || 5010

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

app.use("/email/api/google", googlePubKeyRouter)
app.use("/email/api/email-registry", emailRegistryRouter)
app.use("/email/api/prices", priceRouter)
app.use("/email/api/mailgun", mailgunRouter)

// Schedule cron job to update prices every 10 minutes
cron.schedule("*/10 * * * *", async () => {
  console.log("Running scheduled price update")
  await fetchPrices()
})

// Initial price fetch on startup
fetchPrices().catch((err) => {
  console.error("Error during initial price fetch:", err)
})

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`)
})

export default app
