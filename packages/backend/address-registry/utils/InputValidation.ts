import { z } from "zod"

export const NetworkSchema = z.enum(["testnet", "mainnet", "sandbox"])

export const VerifyArtifactSchema = z.object({
  contractName: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "Invalid version format. Expected: x.y.z"),
})
