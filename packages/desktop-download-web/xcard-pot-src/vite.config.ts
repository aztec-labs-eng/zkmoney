// Builds the pot card for X from the #2797 wallet: copy this folder to packages/web-wallet/xcard-pot on that branch,
// then run `npx vite build --config xcard-pot/vite.config.ts` from packages/web-wallet with the env in README.md. The
// output is committed under public/xcard/pot; a share page per pot sets it as twitter:player with `?f=<pot link>`.
import path from "node:path"
import { mergeConfig, type ConfigEnv } from "vite"
import wallet from "../vite.config"

export default (env: ConfigEnv) =>
  mergeConfig((wallet as (e: ConfigEnv) => object)(env), {
    root: __dirname,
    base: "/xcard/pot/",
    build: {
      outDir: path.resolve(__dirname, "../../desktop-download-web/public/xcard/pot"),
      emptyOutDir: true,
    },
  })
