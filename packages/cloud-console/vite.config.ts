import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

export default defineConfig({
  plugins: [
    react(),
    {
      name: "cloud-console-browser-boundary",
      generateBundle() {
        const modules = [...this.getModuleIds()]
        const forbidden = modules.filter((id) =>
          /(?:@aztec[+/]|@oxide[+/]|packages\/(?:sdk|contracts|backend)\/|front-core\/(?:src|dist)\/(?!cloud-console\/))/.test(
            id,
          ),
        )
        if (forbidden.length)
          this.error(`Wallet runtime in cloud-console bundle: ${forbidden.join(", ")}`)
        this.info(
          `Verified ${modules.length} browser modules: no SDK, PXE, contract, backend or unrelated front-core runtime.`,
        )
      },
    },
  ],
  server: { host: "127.0.0.1", port: 5440, strictPort: true },
  build: { sourcemap: false },
})
