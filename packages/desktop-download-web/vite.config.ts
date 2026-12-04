import react from "@vitejs/plugin-react-swc"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { defineConfig, type Plugin } from "vite"
import { prerender } from "./src/prerenderPlugin"
import { buildTarget } from "./src/buildTarget"
import { findReviewComments, reviewGuardMessage } from "./src/reviewComments"

const production = buildTarget(process.env) === "production"

/**
 * Refuses a production build while any content file still carries a review comment. See
 * src/reviewComments.ts for what counts.
 */
function reviewCommentGuard(): Plugin {
  return {
    name: "docs-review-comment-guard",
    apply: "build",
    buildStart() {
      if (!production) return
      const dir = join(__dirname, "content")
      const files = readdirSync(dir)
        .filter((name) => name.endsWith(".md") || name.endsWith(".json"))
        .sort()
        .map((name) => ({ path: `content/${name}`, text: readFileSync(join(dir, name), "utf8") }))
      const found = findReviewComments(files)
      if (found.length > 0) throw new Error(reviewGuardMessage(found))
    },
  }
}

export default defineConfig({
  plugins: [react(), reviewCommentGuard(), prerender()],
  define: {
    // The network the enclave-images table reads (src/enclaveImages.ts).
    __ENCLAVE_NETWORK__: JSON.stringify(production ? "mainnet" : "testnet"),
  },
})
