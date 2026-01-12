import { describe, it, expect, beforeAll } from "vitest"
import express, { Express } from "express"
import registryRouter from "../routes/registry.js"
import request from "supertest"

describe("Contract Registry API Integration Tests", () => {
  let app: Express

  beforeAll(async () => {
    // Setup Express app with registry routes
    app = express()
    app.use(express.json())
    app.use("/", registryRouter)

    console.log("Registry test setup complete")
  })

  describe("POST /v2/verify-artifact", () => {
    it("should verify artifact with current version (up-to-date)", async () => {
      // TODO: should we include the artifact hash as the source of truth?
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "webauthnModule",
        version: "0.5.0",
        network: "testnet",
      })

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("upToDate")

      expect(response.body.upToDate).toBe(true)

      console.log("Verification result (up-to-date):", response.body)
    })

    it("should verify artifact with old version (outdated)", async () => {
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "webauthnModule",
        version: "0.4.0",
        network: "testnet",
      })

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("upToDate")
      expect(response.body).toHaveProperty("currentVersion")
      expect(response.body).toHaveProperty("currentArtifactHash")
      expect(response.body).toHaveProperty("latestVersion")
      expect(response.body).toHaveProperty("latestArtifactHash")

      expect(response.body.upToDate).toBe(false)
      expect(response.body.currentVersion).toBe("0.5.0")
      expect(response.body.latestVersion).toBe("0.5.0")
      expect(response.body.latestArtifactHash).toBe(
        "0x0b5a2a1fc62dcbdde03b50b54bddb4c0eb1ecbde50ffbb9c65581d56a39bc253",
      )

      console.log("Verification result (outdated):", response.body)
    })

    it("should verify obsidionDeployerFPC contract", async () => {
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "obsidionDeployerFPC",
        version: "0.5.0",
        network: "testnet",
      })

      expect(response.status).toBe(200)
      expect(response.body.upToDate).toBe(true)
    })

    it("should verify all contract types", async () => {
      const contracts = [
        "obsidionDeployerFPC",
        "webauthnModule",
        "devModule",
        "ecdsaR256Module",
        "emailRegistry",
        "identityRegistry",
        "USDC",
        "DAI",
        "WETH",
        "tokenDripper",
        "obsidionAccount",
        "accountEscrow",
      ]

      for (const contractName of contracts) {
        const response = await request(app).post("/v2/verify-artifact").send({
          contractName,
          version: "0.5.0",
          network: "testnet",
        })

        expect(response.status).toBe(200)
        expect(response.body.upToDate).toBe(true)
        console.log(`${contractName}: verified successfully`)
      }
    })

    it("should return 400 if missing required fields", async () => {
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "webauthnModule",
        network: "testnet",
        // Missing version
      })

      expect(response.status).toBe(400)
      expect(response.body.error).toContain(
        "Missing required fields. Expected: contractName, version",
      )
      expect(response.body.code).toBe("VALIDATION_ERROR")
    })

    it("should return 400 if version format is invalid", async () => {
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "webauthnModule",
        version: "1.0", // Invalid format, should be x.y.z
        network: "testnet",
      })

      expect(response.status).toBe(400)
      expect(response.body.error).toContain(
        "Missing required fields. Expected: contractName, version",
      )
      expect(response.body.code).toBe("VALIDATION_ERROR")
    })

    it("should return 404 if contract name is invalid", async () => {
      const response = await request(app).post("/v2/verify-artifact").send({
        contractName: "nonExistentContract",
        version: "0.5.0",
        network: "testnet",
      })

      expect(response.status).toBe(404)
      expect(response.body.error).toContain(
        "Contract 'nonExistentContract' not found in registry. Available contracts: obsidionDeployerFPC, webauthnModule, devModule, ecdsaR256Module, emailRegistry, identityRegistry, USDC, DAI, WETH, tokenDripper, obsidionAccount, accountEscrow",
      )
      expect(response.body.code).toBe("NOT_FOUND")
    })
  })

  describe("GET /v2", () => {
    it("should return full contract registry", async () => {
      const response = await request(app).get("/v2")

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("webauthnModule")
      expect(response.body).toHaveProperty("obsidionDeployerFPC")
      expect(response.body.webauthnModule).toHaveProperty("address")
      expect(response.body.webauthnModule).toHaveProperty("versions")
      expect(Array.isArray(response.body.webauthnModule.versions)).toBe(true)
    })
  })

  describe("GET /v2/:network", () => {
    it("should return contract info for testnet", async () => {
      const response = await request(app).get("/v2/testnet")

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("webauthnModule")
      expect(response.body.webauthnModule).toHaveProperty("address")
      expect(response.body.webauthnModule).toHaveProperty("artifactHash")
      expect(response.body.webauthnModule).toHaveProperty("version")
      expect(response.body.webauthnModule.version).toBe("0.5.0")
    })

    it("should return contract info for mainnet", async () => {
      const response = await request(app).get("/v2/mainnet")

      //for now, this will be empty
      expect(response.body).toEqual({})

      expect(response.status).toBe(200)
    })

    it.skip("should return contract info for sandbox", async () => {
      const response = await request(app).get("/v2/sandbox")

      expect(response.status).toBe(200)
      expect(response.body).toHaveProperty("webauthnModule")
    })

    it("should return 400 for invalid network", async () => {
      const response = await request(app).get("/v2/invalidNetwork")

      expect(response.status).toBe(400)
      expect(response.body).toHaveProperty("error")
      expect(response.body.error).toContain("Invalid network. Use testnet, mainnet, or sandbox")
      expect(response.body.code).toBe("VALIDATION_ERROR")
    })
  })

  // describe("GET / (v1 backward compatibility)", () => {
  //   it("should return v1 contract registry format", async () => {
  //     const response = await request(app).get("/")

  //     expect(response.status).toBe(200)
  //     // V1 format is version-centric
  //     expect(response.body).toHaveProperty("0.5.0")
  //     expect(response.body["0.5.0"]).toHaveProperty("webauthnModule")
  //   })
  // })
})
