import path from "path";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import resolve from "vite-plugin-resolve";
import wasm from "vite-plugin-wasm";

const aztecVersion = "0.65.2";

export default defineConfig({
  plugins: [
    wasm(),
    process.env.NODE_ENV === "production"
      ? /** @type {any} */ resolve({
          "@aztec/bb.js": `export * from "https://unpkg.com/@aztec/bb.js@${aztecVersion}/dest/browser/index.js"`,
        })
      : undefined,
    nodePolyfills({ protocolImports: true }),
  ].filter(Boolean),
  resolve: {
    alias: {
      "fs/promises": "node:fs/promises",
      fs: "node:fs",
      path: "node:path",
      src: path.resolve(__dirname, "src"),
    },
  },
  build: {
    target: "esnext",
    sourcemap: true,
    minify: false,
  },
  base: "/",
  optimizeDeps: {
    // include: ["@aztec/bb.js", "tiny-secp256k1"],
    include: ["tiny-secp256k1"],
    esbuildOptions: {
      target: "esnext",
      sourcemap: true,
      minify: false,
    },
  },
  server: {
    watch: {
      ignored: ["**/node_modules/**", "**/.git/**"],
    },
  },
});
