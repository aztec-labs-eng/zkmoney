import react from "@vitejs/plugin-react-swc"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { walletOrigin } from "./src/xcard/cardConfig"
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

export default defineConfig({
  plugins: [react(), reviewCommentGuard(), prerender()],
  define: {
    // The network the enclave-images table reads (src/enclaveImages.ts). Same signal as the review
    // guard: only the production slot's `vercel build --target=production` reads mainnet.
    "__ENCLAVE_NETWORK__": JSON.stringify(reviewGuardApplies(process.env) ? "mainnet" : "testnet"),
    // The wallet the donation card's Donate opens (src/xcard/cardConfig.ts): a PR build's own preview.
    "import.meta.env.VITE_XCARD_WALLET_ORIGIN": JSON.stringify(walletOrigin(process.env)),
  },
  // The donation card X frames is its own page, apart from the React site.
  build: {
    rollupOptions: {
      input: {
        main: join(__dirname, "index.html"),
        xcard: join(__dirname, "xcard/donate/index.html"),
      },
    },
  },
  // The card reads the config profile and oxide manifest through these workspace packages' sources,
  // so the bundle needs no workspace build first.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  // The same for the tests, which run the card's modules in Node.
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
})
