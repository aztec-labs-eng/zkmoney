import type { StorybookConfig } from "@storybook/react-vite"

import { dirname, resolve } from "path"

import { fileURLToPath } from "url"

function getAbsolutePath(value: string) {
  return dirname(fileURLToPath(import.meta.resolve(`${value}/package.json`)))
}

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  addons: [],
  framework: getAbsolutePath("@storybook/react-vite"),
  viteFinal: async (viteConfig) => {
    const dsAlias = {
      "@obsidion/web-ds": resolve(dirname(fileURLToPath(import.meta.url)), "../src/index.ts"),
    }
    viteConfig.resolve ??= {}
    viteConfig.resolve.alias = Array.isArray(viteConfig.resolve.alias)
      ? [
          ...viteConfig.resolve.alias,
          { find: "@obsidion/web-ds", replacement: dsAlias["@obsidion/web-ds"] },
        ]
      : { ...viteConfig.resolve.alias, ...dsAlias }
    viteConfig.optimizeDeps = {
      ...viteConfig.optimizeDeps,
      include: [
        ...(viteConfig.optimizeDeps?.include ?? []),
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "react-dom/client",
        "@samasante/liquid-glass",
      ],
    }
    return viteConfig
  },
}
export default config
