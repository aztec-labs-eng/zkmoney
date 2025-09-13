import express from "express"
import cors from "cors"
import rateLimit from "express-rate-limit"
// @ts-ignore - bb.js types may not be available in build environment
import { BarretenbergSync, Fr as FrBarretenberg, RawBuffer } from "@aztec/bb.js"
import dotenv from "dotenv"

dotenv.config()

const app = express()
const PORT = process.env.PORT || 3001

// Middleware
app.use(cors())
app.use(express.json({ limit: "10mb" }))
app.use(express.raw({ type: "application/octet-stream", limit: "10mb" }))

// Rate limiting - More generous limits for development
const limiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute window
  max: 10000, // limit each IP to 10000 requests per minute (much more generous)
  message: "Too many requests from this IP, please try again later.",
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  skip: (req) => {
    // Skip rate limiting for health checks
    return req.path === "/health"
  },
})
app.use(limiter)

// Initialize BarretenbergSync singleton
let bbApi: any

async function initializeBarretenberg() {
  try {
    bbApi = await BarretenbergSync.initSingleton(process.env.BB_WASM_PATH)
    console.log("BarretenbergSync initialized successfully")
  } catch (error) {
    console.error("Failed to initialize BarretenbergSync:", error)
    process.exit(1)
  }
}

// Utility functions
function hexToBuffer(hex: string): Buffer {
  return Buffer.from(hex.replace("0x", ""), "hex")
}

function bufferToHex(buffer: Buffer | Uint8Array): string {
  return "0x" + Buffer.from(buffer).toString("hex")
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error"
}

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

// AES128 endpoints
app.post("/aes128/encrypt", async (req, res) => {
  try {
    const { data, iv, key, length } = req.body
    const dataBuffer = hexToBuffer(data)
    const ivBuffer = hexToBuffer(iv)
    const keyBuffer = hexToBuffer(key)

    const result = bbApi.aesEncryptBufferCbc(
      new RawBuffer(dataBuffer),
      new RawBuffer(ivBuffer),
      new RawBuffer(keyBuffer),
      length || dataBuffer.length,
    )

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/aes128/decrypt", async (req, res) => {
  try {
    const { data, iv, key, length } = req.body
    const dataBuffer = hexToBuffer(data)
    const ivBuffer = hexToBuffer(iv)
    const keyBuffer = hexToBuffer(key)

    const result = bbApi.aesDecryptBufferCbc(
      new RawBuffer(dataBuffer),
      new RawBuffer(ivBuffer),
      new RawBuffer(keyBuffer),
      length || dataBuffer.length,
    )

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// ECDSA endpoints
app.post("/ecdsa/computePublicKey", async (req, res) => {
  try {
    const { privateKey, curve = "secp256k1" } = req.body
    const privateKeyBuffer = hexToBuffer(privateKey)
    const curvePrefix = curve === "secp256r1" ? "r" : ""

    const [result] = bbApi
      .getWasm()
      .callWasmExport(`ecdsa_${curvePrefix}_compute_public_key`, [privateKeyBuffer], [64])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/constructSignature", async (req, res) => {
  try {
    const { message, privateKey, curve = "secp256k1" } = req.body
    const messageBuffer = hexToBuffer(message)
    const privateKeyBuffer = hexToBuffer(privateKey)
    const curvePrefix = curve === "secp256r1" ? "r" : ""

    const [r, s, v] = bbApi
      .getWasm()
      .callWasmExport(
        `ecdsa_${curvePrefix}_construct_signature_`,
        [messageBuffer, privateKeyBuffer],
        [32, 32, 1],
      )

    res.json({
      r: bufferToHex(r),
      s: bufferToHex(s),
      v: bufferToHex(v),
    })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/recoverPublicKey", async (req, res) => {
  try {
    const { message, r, s, v, curve = "secp256k1" } = req.body
    const messageBuffer = hexToBuffer(message)
    const rBuffer = hexToBuffer(r)
    const sBuffer = hexToBuffer(s)
    const vBuffer = hexToBuffer(v)
    const curvePrefix = curve === "secp256r1" ? "r" : ""

    const [result] = bbApi
      .getWasm()
      .callWasmExport(
        `ecdsa_${curvePrefix}_recover_public_key_from_signature_`,
        [messageBuffer, rBuffer, sBuffer, vBuffer],
        [64],
      )

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/verifySignature", async (req, res) => {
  try {
    const { message, publicKey, r, s, v, curve = "secp256k1" } = req.body
    const messageBuffer = hexToBuffer(message)
    const publicKeyBuffer = hexToBuffer(publicKey)
    const rBuffer = hexToBuffer(r)
    const sBuffer = hexToBuffer(s)
    const vBuffer = hexToBuffer(v)
    const curvePrefix = curve === "secp256r1" ? "r" : ""

    const [result] = bbApi
      .getWasm()
      .callWasmExport(
        `ecdsa_${curvePrefix}_verify_signature_`,
        [messageBuffer, publicKeyBuffer, rBuffer, sBuffer, vBuffer],
        [1],
      )

    res.json({ result: result[0] === 1 })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Grumpkin endpoints
app.post("/grumpkin/mul", async (req, res) => {
  try {
    const { point, scalar } = req.body
    const pointBuffer = hexToBuffer(point)
    const scalarBuffer = hexToBuffer(scalar)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__mul", [pointBuffer, scalarBuffer], [64])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/add", async (req, res) => {
  try {
    const { pointA, pointB } = req.body
    const pointABuffer = hexToBuffer(pointA)
    const pointBBuffer = hexToBuffer(pointB)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__add", [pointABuffer, pointBBuffer], [64])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/batchMul", async (req, res) => {
  try {
    const { points, scalar } = req.body
    const pointsBuffer = Buffer.concat(points.map((p: string) => hexToBuffer(p)))
    const scalarBuffer = hexToBuffer(scalar)
    const numPoints = points.length
    const pointsByteLength = numPoints * 64 // Point.SIZE_IN_BYTES = 64

    const [result] = bbApi
      .getWasm()
      .callWasmExport(
        "ecc_grumpkin__batch_mul",
        [pointsBuffer, scalarBuffer, numPoints],
        [pointsByteLength],
      )

    const parsedResults = []
    for (let i = 0; i < pointsByteLength; i += 64) {
      parsedResults.push(bufferToHex(result.subarray(i, i + 64)))
    }

    res.json({ result: parsedResults })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/getRandomScalar", async (req, res) => {
  try {
    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__get_random_scalar_mod_circuit_modulus", [], [32])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/reduce512Buffer", async (req, res) => {
  try {
    const { buffer } = req.body
    const bufferData = hexToBuffer(buffer)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__reduce512_buffer_mod_circuit_modulus", [bufferData], [32])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Schnorr endpoints
app.post("/schnorr/computePublicKey", async (req, res) => {
  try {
    const { privateKey } = req.body
    const privateKeyBuffer = hexToBuffer(privateKey)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("schnorr_compute_public_key", [privateKeyBuffer], [64])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/schnorr/constructSignature", async (req, res) => {
  try {
    const { message, privateKey } = req.body
    const messageBuffer = hexToBuffer(message)
    const privateKeyBuffer = hexToBuffer(privateKey)

    const [s, e] = bbApi
      .getWasm()
      .callWasmExport("schnorr_construct_signature", [messageBuffer, privateKeyBuffer], [32, 32])

    res.json({
      s: bufferToHex(s),
      e: bufferToHex(e),
    })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/schnorr/verifySignature", async (req, res) => {
  try {
    const { message, publicKey, s, e } = req.body
    const messageBuffer = hexToBuffer(message)
    const publicKeyBuffer = hexToBuffer(publicKey)
    const sBuffer = hexToBuffer(s)
    const eBuffer = hexToBuffer(e)

    const [result] = bbApi
      .getWasm()
      .callWasmExport(
        "schnorr_verify_signature",
        [messageBuffer, publicKeyBuffer, sBuffer, eBuffer],
        [1],
      )

    res.json({ result: result[0] === 1 })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Secp256k1 endpoints
app.post("/secp256k1/mul", async (req, res) => {
  try {
    const { point, scalar } = req.body
    const pointBuffer = hexToBuffer(point)
    const scalarBuffer = hexToBuffer(scalar)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__mul", [pointBuffer, scalarBuffer], [64])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/secp256k1/getRandomScalar", async (req, res) => {
  try {
    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__get_random_scalar_mod_circuit_modulus", [], [32])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/secp256k1/reduce512Buffer", async (req, res) => {
  try {
    const { buffer } = req.body
    const bufferData = hexToBuffer(buffer)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__reduce512_buffer_mod_circuit_modulus", [bufferData], [32])

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// BN254 field operations
app.post("/bn254/sqrt", async (req, res) => {
  try {
    const { field } = req.body
    const fieldBuffer = hexToBuffer(field)

    const [buf] = bbApi.getWasm().callWasmExport(
      "bn254_fr_sqrt",
      [fieldBuffer],
      [33], // 32 bytes + 1 byte for success flag
    )

    const isSqrt = buf[0] === 1
    if (!isSqrt) {
      res.json({ result: null, success: false })
    } else {
      res.json({
        result: bufferToHex(buf.slice(1)),
        success: true,
      })
    }
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// ACIR VK as fields
app.post("/acir/vkAsFieldsMegaHonk", async (req, res) => {
  try {
    const { input } = req.body
    const inputBuffer = hexToBuffer(input)

    const result = bbApi.acirVkAsFieldsMegaHonk(new RawBuffer(inputBuffer))
    const fields = result.map((bbFr: any) => bufferToHex(bbFr.toBuffer()))

    res.json({ result: fields })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Pedersen endpoints
app.post("/pedersen/commit", async (req, res) => {
  try {
    const { input, offset = 0 } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const point = bbApi.pedersenCommit(inputBuffers, offset)

    res.json({
      x: bufferToHex(point.x.toBuffer()),
      y: bufferToHex(point.y.toBuffer()),
    })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/pedersen/hash", async (req, res) => {
  try {
    const { input, index = 0 } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const hash = bbApi.pedersenHash(inputBuffers, index)

    res.json({ result: bufferToHex(hash.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/pedersen/hashBuffer", async (req, res) => {
  try {
    const { input, index = 0 } = req.body
    const inputBuffer = hexToBuffer(input)

    const result = bbApi.pedersenHashBuffer(inputBuffer, index)

    res.json({ result: bufferToHex(result.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Poseidon2 endpoints
app.post("/poseidon2/hash", async (req, res) => {
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const hash = bbApi.poseidon2Hash(inputBuffers)

    res.json({ result: bufferToHex(hash.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashWithSeparator", async (req, res) => {
  console.log("poseidon2/hashWithSeparator", req.body)
  try {
    const { input, separator } = req.body

    // Convert separator number to a proper 32-byte field element buffer
    // Create a 32-byte buffer and write the separator as a big-endian integer
    const separatorBuffer = Buffer.alloc(32, 0)
    if (separator < 256) {
      // For small numbers, write at the least significant byte (big-endian)
      separatorBuffer.writeUInt8(separator, 31)
    } else {
      // For larger numbers, write as big-endian 32-bit integer
      separatorBuffer.writeUInt32BE(separator, 28)
    }

    const separatorFr = new FrBarretenberg(separatorBuffer)
    const inputBuffers = [
      separatorFr,
      ...input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex))),
    ]

    const hash = bbApi.poseidon2Hash(inputBuffers)

    res.json({ result: bufferToHex(hash.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashAccumulate", async (req, res) => {
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const result = bbApi.poseidon2HashAccumulate(inputBuffers)

    res.json({ result: bufferToHex(result.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/permutation", async (req, res) => {
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const res_data = bbApi.poseidon2Permutation(inputBuffers)

    res.json({ result: res_data.map((o: any) => bufferToHex(o.toBuffer())) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashBytes", async (req, res) => {
  try {
    const { input } = req.body
    const inputBuffer = hexToBuffer(input)

    // Convert bytes to field elements (31 bytes per field element)
    const inputFields = []
    for (let i = 0; i < inputBuffer.length; i += 31) {
      const fieldBytes = Buffer.alloc(32, 0)
      inputBuffer.slice(i, i + 31).copy(fieldBytes)
      fieldBytes.reverse() // Noir builds as little-endian
      inputFields.push(new FrBarretenberg(fieldBytes))
    }

    const result = bbApi.poseidon2Hash(inputFields)

    res.json({ result: bufferToHex(result.toBuffer()) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Random bytes endpoint
app.post("/randomBytes", async (req, res) => {
  try {
    const { length } = req.body
    const result = bbApi.randomBytes(length)

    res.json({ result: bufferToHex(result) })
  } catch (error) {
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Error handling middleware
app.use((error: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error("Unhandled error:", error)
  res.status(500).json({ error: "Internal server error" })
})

// 404 handler
app.use("*", (req, res) => {
  res.status(404).json({ error: "Endpoint not found" })
})

// Initialize and start server
async function startServer() {
  await initializeBarretenberg()

  app.listen(PORT, () => {
    console.log(`BB Server running on port ${PORT}`)
    console.log(`Health check available at http://localhost:${PORT}/health`)
  })
}

startServer().catch((error) => {
  console.error("Failed to start server:", error)
  process.exit(1)
})
