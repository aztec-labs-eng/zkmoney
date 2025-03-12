// import type { Request, Response } from "express"
// import dotenv from "dotenv"
// import { EmailRegistryService } from "../services/EmailRegistryService"

// dotenv.config()

// export class EmailRegistryController {
//   private service: EmailRegistryService

//   constructor() {
//     this.service = new EmailRegistryService()
//   }

//   updateGooglePubKey = async (req: Request, res: Response): Promise<void> => {
//     try {
//       await this.service.initialize()
//       await this.service.getOrDeployContract()
//       const contractAddress = await this.service.updateContractJWK_ID(this.service.contract!)

//       res.status(200).json({
//         message: "Public keys updated successfully",
//         contractAddress,
//       })
//     } catch (error) {
//       console.error("Error:", error)
//       res.status(500).json({
//         error: "Transaction failed",
//         details: error instanceof Error ? error.message : "Unknown error",
//       })
//     }
//   }
// }

// export const emailRegistryController = new EmailRegistryController()
