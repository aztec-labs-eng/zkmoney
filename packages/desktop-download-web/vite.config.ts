import react from "@vitejs/plugin-react-swc"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { donationPage } from "./api/donation-card"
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

/**
 * On a PR preview with the card's demo states on, /xcard/post/ is a share page for the demo card, so
 * the card can be posted on X before /d/<code> deploys: a preview takes vercel.json and api/ from
 * the PR's base. `?d` is the real link Donate opens in the PR's wallet preview.
 */
function xcardPreviewPost(): Plugin {
  return {
    name: "xcard-preview-post",
    apply: "build",
    generateBundle() {
      const pr = process.env.XCARD_PR_NUMBER
      const code = process.env.XCARD_PREVIEW_CODE
      if (process.env.VITE_XCARD_FIXTURES !== "true" || !pr || !code) return
      const origin = `https://desktop-download-web-pr-${pr}-zkpassport.vercel.app`
      const page = donationPage(origin, walletOrigin(process.env), code).replaceAll(
        `/xcard/donate/?d=${code}`,
        `/xcard/donate/?demo=1&d=${code}`,
      )
      this.emitFile({ type: "asset", fileName: "xcard/post/index.html", source: page })
    },
  }
}

export default defineConfig({
  plugins: [react(), reviewCommentGuard(), prerender(), xcardPreviewPost()],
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
