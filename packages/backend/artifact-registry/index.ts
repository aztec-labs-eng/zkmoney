import express, { Request, Response, RequestHandler } from "express"
import { ContractArtifactSchema } from "@aztec/stdlib/abi"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { promises as fs } from "fs"
import path from "path"
import { fileURLToPath } from "url"
import cors from "cors"

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
// rsync -av --exclude='.git' --exclude='node_modules' -e "ssh -i ~/.ssh/aws_pixie" ./artifact-registry/ ubuntu@pxe.obsidion.xyz:/home/ubuntu/artifact-registry/

const app = express()
const port = 8082
// Fix for __dirname in ES modules
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const artifactsDir = path.join(__dirname, "artifacts")
const hashMapPath = path.join(__dirname, "artifact-hash-map.json")

const downloadURLHead = "https://registry.obsidion.xyz/download-artifacts"
// const downloadURLHead = "http://localhost:8082/download-artifacts"

// Map of artifact hash to file name
const artifactHashMap: Map<string, string> = new Map()

// Increase the JSON body size limit to handle large payloads (e.g., 5MB)
app.use(express.json({ limit: "50mb" }))
app.use(express.urlencoded({ extended: true, limit: "50mb" }))

// Configure CORS
app.use(
  cors({
    origin: "*", // Allow all origins in development
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
)

// Ensure artifacts directory exists
app.use(async (req, res, next) => {
  try {
    await fs.mkdir(artifactsDir, { recursive: true })
    next()
  } catch (error) {
    console.error("Error creating artifacts directory:", error)
    res.status(500).send({ error: "Server error" })
  }
})

// POST endpoint to store contract artifact
//  TODO: This is going to need protection?
app.post("/artifacts", async (req: Request, res: Response) => {
  console.log("")
  console.log("POST endpoint to store contract artifact: ", req.body.name)
  try {
    const artifact = ContractArtifactSchema.parse(JSON.parse(JSON.stringify(req.body)))
    console.log("parsing artifact...")
    //   const artifact = ContractArtifactSchema.parse(req.body)

    const artifactHash = (await computeArtifactHash(artifact)).toString()
    console.log("artifactHash: ", artifactHash)

    // const fileName = artifact.name.replace(/ /g, "_") + "-" + artifactHash.slice(0, 8)
    const fileName = artifact.name.replace(/ /g, "_") + "-" + artifactHash
    const filePath = path.join(artifactsDir, `${fileName}.json`)

    // Store the hash and file name in the map
    artifactHashMap.set(artifactHash, fileName)

    // Save the updated hash map to disk
    await saveArtifactHashMap()

    await fs.writeFile(filePath, JSON.stringify(artifact, null, 2))

    // Return the download URL
    const downloadUrl = `${downloadURLHead}/${artifactHash}`
    console.log(
      "Storing artifact:",
      "downloadUrl",
      downloadUrl,
      "artifactHash",
      artifactHash,
      "fileName",
      fileName,
    )

    // res.status(200).json({ url: downloadUrl })
    res.status(200).json(downloadUrl)
  } catch (error) {
    console.error("Error writing file:", error)
    res.status(500).send({ error: "Error storing data" })
  }
})

// GET endpoint to fetch artifact by hash
app.get("/artifacts", (async (req: Request, res: Response) => {
  console.log("")
  console.log("GET endpoint to fetch artifact URL by hash: ", req.query.id)
  try {
    const artifactHash = req.query.id as string

    if (!artifactHash) {
      return res.status(400).json({ error: "Missing artifact hash ID" })
    }

    let url = null

    // Check if the artifact hash is in the map
    const fileName = artifactHashMap.get(artifactHash)
    console.log("fileName: ", fileName)
    if (fileName) {
      // Check if artifact file exists
      const filePath = path.join(artifactsDir, `${fileName}.json`)
      console.log("filePath: ", filePath)
      try {
        await fs.access(filePath)
        url = `${downloadURLHead}/${artifactHash}`
        console.log("url: ", url)
      } catch (error) {
        // File doesn't exist - keep downloadUrl as null
      }
    }

    console.log("downloadUrl: ", url, "artifactHash: ", artifactHash, "fileName: ", fileName)
    res.status(200).json(url ?? null)
  } catch (error) {
    console.error("Error retrieving artifact:", error)
    res.status(500).send({ error: "Server error" })
  }
}) as RequestHandler)

// GET endpoint to fetch artifact by download URL
app.get("/download-artifacts/:artifactHash", (async (req: Request, res: Response) => {
  console.log("")
  console.log("GET endpoint to fetch artifact by download URL: ", req.params.artifactHash)
  try {
    const artifactHash = req.params.artifactHash

    if (!artifactHash) {
      return res.status(400).json({ error: "Missing artifact hash ID" })
    }

    // Look up the file name from the artifact hash map
    const fileName = artifactHashMap.get(artifactHash)

    if (!fileName) {
      return res.status(404).json({ error: "Artifact not found" })
    }

    const filePath = path.join(artifactsDir, `${fileName}.json`)

    // Check if the file exists
    try {
      await fs.access(filePath)
    } catch (error) {
      return res.status(404).json({ error: "Artifact file not found" })
    }

    // Read and return the artifact file
    const artifactData = await fs.readFile(filePath, "utf8")
    const artifact = JSON.parse(artifactData)

    res.status(200).json(artifact)
  } catch (error) {
    console.error("Error retrieving artifact:", error)
    res.status(500).send({ error: "Server error" })
  }
}) as RequestHandler)

// Start the server
app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`)
})

// Load artifact hash map from file if it exists
async function loadArtifactHashMap() {
  try {
    const data = await fs.readFile(hashMapPath, "utf8")
    const mapEntries = JSON.parse(data)
    for (const [key, value] of Object.entries(mapEntries)) {
      artifactHashMap.set(key, value as string)
    }
    console.log(`Loaded ${artifactHashMap.size} entries to artifact hash map`)
  } catch (error) {
    console.log("No existing artifact hash map found, starting with empty map")
  }
}

// Save artifact hash map to file
async function saveArtifactHashMap() {
  const mapObj = Object.fromEntries(artifactHashMap)
  await fs.writeFile(hashMapPath, JSON.stringify(mapObj, null, 2))
  console.log(`Saved ${artifactHashMap.size} entries to artifact hash map`)
}

// Load the map when starting the server
loadArtifactHashMap().catch((err) => {
  console.error("Error loading artifact hash map:", err)
})
