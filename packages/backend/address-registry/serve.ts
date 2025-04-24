import express from "express"
import { readFileSync } from "fs"

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
// rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry/

type DeployedContractAddresses = {
  obsidionDeployerFPC: string
  obsidionDeployerFPCSigningKey: string
  webauthnModule: string
  devModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcAddress: string
  emailRegistry: string
  identityRegistry: string
  burnerContract: boolean
}

function serve() {
  // Start Express server
  const app = express()

  // Endpoint to expose the contract address
  app.get(`/*`, (req, res) => {
    // fetch deployed contracts from deployed-contracts.json
    const deployedContracts = JSON.parse(
      readFileSync("deployed-contracts.json", "utf8"),
    ) as DeployedContractAddresses

    res.json(deployedContracts)
  })

  // Start listening on port 8081
  const PORT = 8081
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`)
  })
}

serve()
