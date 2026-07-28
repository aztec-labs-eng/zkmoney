import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vite"

// The design system ships no prebuilt dist in dev, so resolve it to source — same
// redirection .storybook/main.ts uses. CSS and fonts are imported by subpath and
// resolve through the workspace symlink.
const WEB_DS_SRC = fileURLToPath(new URL("../design-system/src/index.ts", import.meta.url))

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Exact match only — the CSS/font subpath imports must keep resolving through
    // the workspace symlink.
    alias: [{ find: /^@obsidion\/web-ds$/, replacement: WEB_DS_SRC }],
  },
})
