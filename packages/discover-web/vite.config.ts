import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vite"

const ROOT = fileURLToPath(new URL(".", import.meta.url))

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        main: `${ROOT}index.html`,
        notFound: `${ROOT}404.html`,
      },
    },
  },
})
