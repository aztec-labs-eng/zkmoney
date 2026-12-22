import { recompilePaylinks } from "./paylinkCodegen.js"

recompilePaylinks().catch((error) => {
  console.error("\n❌ Paylink recompilation failed:", error)
  process.exit(1)
})
