import react from "@vitejs/plugin-react-swc"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { defineConfig, type Plugin } from "vite"
import { assertNoDraftFaq } from "./src/faq"
import { prerender } from "./src/prerenderPlugin"
import { findReviewComments, reviewGuardApplies, reviewGuardMessage } from "./src/reviewComments"

/**
 * Refuses a production build while any content file still carries a review comment. See
 * src/reviewComments.ts for what counts and when the guard applies.
 */
function reviewCommentGuard(): Plugin {
  return {
    name: "docs-review-comment-guard",
    apply: "build",
    buildStart() {
      if (!reviewGuardApplies(process.env)) return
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

function faqDraftGuard(): Plugin {
  return {
    name: "docs-faq-draft-guard",
    apply: "build",
    config() {
      assertNoDraftFaq(readFileSync(join(__dirname, "content/faq.json"), "utf8"))
    },
  }
}

export default defineConfig({
  plugins: [react(), reviewCommentGuard(), faqDraftGuard(), prerender()],
  define: {
    // The network the enclave-images table reads (src/enclaveImages.ts). Same signal as the review
    // guard: only the production slot's `vercel build --target=production` reads mainnet.
    __ENCLAVE_NETWORK__: JSON.stringify(reviewGuardApplies(process.env) ? "mainnet" : "testnet"),
  },
})
