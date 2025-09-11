/**
 * Simple test script to verify bb-server functionality
 * Run this to test that the server starts and basic endpoints work
 */

import { createBBServerClient } from "./client.js"

async function testServer() {
  const client = createBBServerClient({
    baseUrl: "http://localhost:3001",
    timeout: 5000,
  })

  try {
    console.log("🔍 Testing bb-server health check...")
    const health = await client.health()
    console.log("✅ Health check passed:", health)

    console.log("🔍 Testing random bytes generation...")
    const randomBytes = await client.randomBytes(32)
    console.log("✅ Random bytes generated:", randomBytes.length, "bytes")

    console.log("🎉 All tests passed! BB Server is working correctly.")
  } catch (error) {
    console.error("❌ Test failed:", error)
    console.error("Make sure bb-server is running on port 3001")
    console.error("Start the server with: npm run start:dev")
  }
}

// Run the test if this file is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  testServer()
}
