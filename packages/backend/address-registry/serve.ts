import express from "express"
import registryRouter from "./routes/registry.js"

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
// rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry/

function serve() {
  // Start Express server
  const app = express()

  // Middleware to parse JSON request bodies
  app.use(express.json())

  // Use the registry router
  app.use("/", registryRouter)

  // Start listening on port 8081
  const PORT = 8081
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`)
    console.log(`V1 API: http://localhost:${PORT}/`)
    console.log(`V2 API: http://localhost:${PORT}/v2`)
    console.log(`V2 Network API: http://localhost:${PORT}/v2/:network`)
    console.log(`V2 Verify Artifact API: POST http://localhost:${PORT}/v2/verify-artifact`)
  })
}

serve()
