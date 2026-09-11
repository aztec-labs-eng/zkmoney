import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["test/cloud-console/*.test.ts*"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
})
