import express from "express"
import dotenv from "dotenv"
import cors from "cors"
import cron from "node-cron"
import googlePubKeyRouter from "./src/routes/googlePubKey"
import emailRegistryRouter from "./src/routes/emailRegistry"

dotenv.config()

const app = express()
const PORT = process.env.PORT || 5010

app.use(cors())
app.use(express.json())

app.use("/api/google", googlePubKeyRouter)
app.use("/api/email-registry", emailRegistryRouter)

// Initialize the service for scheduled updates
// const emailRegistryService = new EmailRegistryService()
let isInitialized = false

// TOODO: implements time counter and its endpoint for google key updates
const updateGoogleKeys = async () => {
  try {
    // TOODO: this part can be moved to contract-deployer?
    // if (!isInitialized) {
    //   await emailRegistryService.initialize()
    //   await emailRegistryService.getOrDeployContract()
    isInitialized = true
    // }
    // const aud = process.env.GOOGLE_CLIENT_ID
    // if (!aud) {
    //   throw new Error("GOOGLE_CLIENT_ID is not set")
    // }
    // await emailRegistryService.updateContractJWK_ID(emailRegistryService.contract!)
    // await emailRegistryService.addAudToContract(aud)
    console.log("Scheduled Google keys update completed")
  } catch (error) {
    console.error("Error updating Google keys:", error)
  }
}

// Schedule Google key updates every 24 hours
cron.schedule("0 0 * * *", updateGoogleKeys)

// Initial update
updateGoogleKeys()

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`)
})

export default app
