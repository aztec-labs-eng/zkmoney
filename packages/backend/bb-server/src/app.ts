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
  console.log("🔐 AES128 ENCRYPT called with:", req.body)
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

    console.log("✅ AES128 ENCRYPT result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ AES128 ENCRYPT error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/aes128/decrypt", async (req, res) => {
  console.log("🔓 AES128 DECRYPT called with:", req.body)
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

    console.log("✅ AES128 DECRYPT result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ AES128 DECRYPT error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// ECDSA endpoints
app.post("/ecdsa/computePublicKey", async (req, res) => {
  console.log("🔑 ECDSA COMPUTE PUBLIC KEY called with:", req.body)
  try {
    const { privateKey, curve = "secp256k1" } = req.body
    const privateKeyBuffer = hexToBuffer(privateKey)
    const curvePrefix = curve === "secp256r1" ? "r" : ""

    const [result] = bbApi
      .getWasm()
      .callWasmExport(`ecdsa_${curvePrefix}_compute_public_key`, [privateKeyBuffer], [64])

    console.log("✅ ECDSA COMPUTE PUBLIC KEY result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ ECDSA COMPUTE PUBLIC KEY error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/constructSignature", async (req, res) => {
  console.log("✍️ ECDSA CONSTRUCT SIGNATURE called with:", req.body)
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

    const result = {
      r: bufferToHex(r),
      s: bufferToHex(s),
      v: bufferToHex(v),
    }
    console.log("✅ ECDSA CONSTRUCT SIGNATURE result:", result)
    res.json(result)
  } catch (error) {
    console.error("❌ ECDSA CONSTRUCT SIGNATURE error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/recoverPublicKey", async (req, res) => {
  console.log("🔍 ECDSA RECOVER PUBLIC KEY called with:", req.body)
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

    console.log("✅ ECDSA RECOVER PUBLIC KEY result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ ECDSA RECOVER PUBLIC KEY error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/ecdsa/verifySignature", async (req, res) => {
  console.log("✔️ ECDSA VERIFY SIGNATURE called with:", req.body)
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

    const verified = result[0] === 1
    console.log("✅ ECDSA VERIFY SIGNATURE result:", verified)
    res.json({ result: verified })
  } catch (error) {
    console.error("❌ ECDSA VERIFY SIGNATURE error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Grumpkin endpoints
app.post("/grumpkin/mul", async (req, res) => {
  console.log("🔢 GRUMPKIN MUL called with:", req.body)
  try {
    const { point, scalar } = req.body
    const pointBuffer = hexToBuffer(point)
    const scalarBuffer = hexToBuffer(scalar)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__mul", [pointBuffer, scalarBuffer], [64])

    console.log("✅ GRUMPKIN MUL result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ GRUMPKIN MUL error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/add", async (req, res) => {
  console.log("➕ GRUMPKIN ADD called with:", req.body)
  try {
    const { pointA, pointB } = req.body
    const pointABuffer = hexToBuffer(pointA)
    const pointBBuffer = hexToBuffer(pointB)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__add", [pointABuffer, pointBBuffer], [64])

    console.log("✅ GRUMPKIN ADD result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ GRUMPKIN ADD error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/batchMul", async (req, res) => {
  console.log("🔢📦 GRUMPKIN BATCH MUL called with:", {
    points: `${req.body.points?.length} points`,
    scalar: req.body.scalar,
  })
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

    console.log("✅ GRUMPKIN BATCH MUL result:", `${parsedResults.length} results`)
    res.json({ result: parsedResults })
  } catch (error) {
    console.error("❌ GRUMPKIN BATCH MUL error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/getRandomScalar", async (req, res) => {
  console.log("🎲 GRUMPKIN GET RANDOM SCALAR called")
  try {
    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__get_random_scalar_mod_circuit_modulus", [], [32])

    console.log("✅ GRUMPKIN GET RANDOM SCALAR result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ GRUMPKIN GET RANDOM SCALAR error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/grumpkin/reduce512Buffer", async (req, res) => {
  console.log("📉 GRUMPKIN REDUCE 512 BUFFER called with:", req.body)
  try {
    const { buffer } = req.body
    const bufferData = hexToBuffer(buffer)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_grumpkin__reduce512_buffer_mod_circuit_modulus", [bufferData], [32])

    console.log("✅ GRUMPKIN REDUCE 512 BUFFER result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ GRUMPKIN REDUCE 512 BUFFER error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Schnorr endpoints
app.post("/schnorr/computePublicKey", async (req, res) => {
  console.log("🔑 SCHNORR COMPUTE PUBLIC KEY called with:", req.body)
  try {
    const { privateKey } = req.body
    const privateKeyBuffer = hexToBuffer(privateKey)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("schnorr_compute_public_key", [privateKeyBuffer], [64])

    console.log("✅ SCHNORR COMPUTE PUBLIC KEY result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ SCHNORR COMPUTE PUBLIC KEY error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/schnorr/constructSignature", async (req, res) => {
  console.log("✍️ SCHNORR CONSTRUCT SIGNATURE called with:", req.body)
  try {
    const { message, privateKey } = req.body
    const messageBuffer = hexToBuffer(message)
    const privateKeyBuffer = hexToBuffer(privateKey)

    const [s, e] = bbApi
      .getWasm()
      .callWasmExport("schnorr_construct_signature", [messageBuffer, privateKeyBuffer], [32, 32])

    const result = {
      s: bufferToHex(s),
      e: bufferToHex(e),
    }
    console.log("✅ SCHNORR CONSTRUCT SIGNATURE result:", result)
    res.json(result)
  } catch (error) {
    console.error("❌ SCHNORR CONSTRUCT SIGNATURE error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/schnorr/verifySignature", async (req, res) => {
  console.log("✔️ SCHNORR VERIFY SIGNATURE called with:", req.body)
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

    const verified = result[0] === 1
    console.log("✅ SCHNORR VERIFY SIGNATURE result:", verified)
    res.json({ result: verified })
  } catch (error) {
    console.error("❌ SCHNORR VERIFY SIGNATURE error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Secp256k1 endpoints
app.post("/secp256k1/mul", async (req, res) => {
  console.log("🔢 SECP256K1 MUL called with:", req.body)
  try {
    const { point, scalar } = req.body
    const pointBuffer = hexToBuffer(point)
    const scalarBuffer = hexToBuffer(scalar)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__mul", [pointBuffer, scalarBuffer], [64])

    console.log("✅ SECP256K1 MUL result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ SECP256K1 MUL error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/secp256k1/getRandomScalar", async (req, res) => {
  console.log("🎲 SECP256K1 GET RANDOM SCALAR called")
  try {
    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__get_random_scalar_mod_circuit_modulus", [], [32])

    console.log("✅ SECP256K1 GET RANDOM SCALAR result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ SECP256K1 GET RANDOM SCALAR error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/secp256k1/reduce512Buffer", async (req, res) => {
  console.log("📉 SECP256K1 REDUCE 512 BUFFER called with:", req.body)
  try {
    const { buffer } = req.body
    const bufferData = hexToBuffer(buffer)

    const [result] = bbApi
      .getWasm()
      .callWasmExport("ecc_secp256k1__reduce512_buffer_mod_circuit_modulus", [bufferData], [32])

    console.log("✅ SECP256K1 REDUCE 512 BUFFER result:", bufferToHex(result))
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ SECP256K1 REDUCE 512 BUFFER error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// BN254 field operations
app.post("/bn254/sqrt", async (req, res) => {
  console.log("√ BN254 SQRT called with:", req.body)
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
      console.log("✅ BN254 SQRT result: no square root exists")
      res.json({ result: null, success: false })
    } else {
      const result = bufferToHex(buf.slice(1))
      console.log("✅ BN254 SQRT result:", result)
      res.json({
        result: result,
        success: true,
      })
    }
  } catch (error) {
    console.error("❌ BN254 SQRT error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// ACIR VK as fields
app.post("/acir/vkAsFieldsMegaHonk", async (req, res) => {
  console.log("🔧 ACIR VK AS FIELDS MEGA HONK called with input length:", req.body.input?.length)
  try {
    const { input } = req.body
    const inputBuffer = hexToBuffer(input)

    const result = bbApi.acirVkAsFieldsMegaHonk(new RawBuffer(inputBuffer))
    const fields = result.map((bbFr: any) => bufferToHex(bbFr.toBuffer()))

    console.log("✅ ACIR VK AS FIELDS MEGA HONK result:", `${fields.length} fields`)
    res.json({ result: fields })
  } catch (error) {
    console.error("❌ ACIR VK AS FIELDS MEGA HONK error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Pedersen endpoints
app.post("/pedersen/commit", async (req, res) => {
  console.log("🔒 PEDERSEN COMMIT called with:", {
    inputLength: req.body.input?.length,
    offset: req.body.offset,
  })
  try {
    const { input, offset = 0 } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const point = bbApi.pedersenCommit(inputBuffers, offset)

    const result = {
      x: bufferToHex(point.x.toBuffer()),
      y: bufferToHex(point.y.toBuffer()),
    }
    console.log("✅ PEDERSEN COMMIT result:", result)
    res.json(result)
  } catch (error) {
    console.error("❌ PEDERSEN COMMIT error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/pedersen/hash", async (req, res) => {
  console.log("🔗 PEDERSEN HASH called with:", {
    inputLength: req.body.input?.length,
    index: req.body.index,
  })
  try {
    const { input, index = 0 } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const hash = bbApi.pedersenHash(inputBuffers, index)

    const result = bufferToHex(hash.toBuffer())
    console.log("✅ PEDERSEN HASH result:", result)
    res.json({ result: result })
  } catch (error) {
    console.error("❌ PEDERSEN HASH error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/pedersen/hashBuffer", async (req, res) => {
  console.log("🔗📦 PEDERSEN HASH BUFFER called with:", {
    inputLength: req.body.input?.length,
    index: req.body.index,
  })
  try {
    const { input, index = 0 } = req.body
    const inputBuffer = hexToBuffer(input)

    const result = bbApi.pedersenHashBuffer(inputBuffer, index)

    const hashResult = bufferToHex(result.toBuffer())
    console.log("✅ PEDERSEN HASH BUFFER result:", hashResult)
    res.json({ result: hashResult })
  } catch (error) {
    console.error("❌ PEDERSEN HASH BUFFER error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Poseidon2 endpoints
app.post("/poseidon2/hash", async (req, res) => {
  console.log("🌊 POSEIDON2 HASH called with:", { inputLength: req.body.input?.length })
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const hash = bbApi.poseidon2Hash(inputBuffers)

    const result = bufferToHex(hash.toBuffer())
    console.log("✅ POSEIDON2 HASH result:", result)
    res.json({ result: result })
  } catch (error) {
    console.error("❌ POSEIDON2 HASH error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashWithSeparator", async (req, res) => {
  console.log("🌊🔗 POSEIDON2 HASH WITH SEPARATOR called with:", {
    inputLength: req.body.input?.length,
    separator: req.body.separator,
  })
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

    const result = bufferToHex(hash.toBuffer())
    console.log("✅ POSEIDON2 HASH WITH SEPARATOR result:", result)
    res.json({ result: result })
  } catch (error) {
    console.error("❌ POSEIDON2 HASH WITH SEPARATOR error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashAccumulate", async (req, res) => {
  console.log("🌊📈 POSEIDON2 HASH ACCUMULATE called with:", {
    inputLength: req.body.input?.length,
  })
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const result = bbApi.poseidon2HashAccumulate(inputBuffers)

    const hashResult = bufferToHex(result.toBuffer())
    console.log("✅ POSEIDON2 HASH ACCUMULATE result:", hashResult)
    res.json({ result: hashResult })
  } catch (error) {
    console.error("❌ POSEIDON2 HASH ACCUMULATE error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/permutation", async (req, res) => {
  console.log("🌊🔄 POSEIDON2 PERMUTATION called with:", { inputLength: req.body.input?.length })
  try {
    const { input } = req.body
    const inputBuffers = input.map((hex: string) => new FrBarretenberg(hexToBuffer(hex)))

    const res_data = bbApi.poseidon2Permutation(inputBuffers)

    const result = res_data.map((o: any) => bufferToHex(o.toBuffer()))
    console.log("✅ POSEIDON2 PERMUTATION result:", `${result.length} permutation results`)
    res.json({ result: result })
  } catch (error) {
    console.error("❌ POSEIDON2 PERMUTATION error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

app.post("/poseidon2/hashBytes", async (req, res) => {
  console.log("🌊📦 POSEIDON2 HASH BYTES called with input length:", req.body.input?.length)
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

    const hashResult = bufferToHex(result.toBuffer())
    console.log("✅ POSEIDON2 HASH BYTES result:", hashResult)
    res.json({ result: hashResult })
  } catch (error) {
    console.error("❌ POSEIDON2 HASH BYTES error:", error)
    res.status(500).json({ error: getErrorMessage(error) })
  }
})

// Random bytes endpoint
app.post("/randomBytes", async (req, res) => {
  console.log("🎲📦 RANDOM BYTES called with:", req.body)
  try {
    const { length } = req.body
    const result = bbApi.randomBytes(length)

    console.log("✅ RANDOM BYTES result length:", result.length)
    res.json({ result: bufferToHex(result) })
  } catch (error) {
    console.error("❌ RANDOM BYTES error:", error)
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
