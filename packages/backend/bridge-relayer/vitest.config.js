import { defineConfig } from "vitest/config";
export default defineConfig({
    test: {
        globals: true,
        environment: "node",
        globalSetup: "./test/globalSetup.ts",
        env: {
            DATABASE_URL: process.env.DATABASE_URL_LOCAL ||
                "postgres://postgres:postgres@localhost:5434/bridge_relayer_test",
        },
        testTimeout: 300000, // 5 minutes for integration tests
        hookTimeout: 300000,
        teardownTimeout: 300000,
        include: ["test/**/*.test.ts"],
        exclude: ["**/node_modules/**", "**/dist/**"],
        // Run tests sequentially
        pool: "forks",
        poolOptions: {
            forks: {
                singleFork: true,
            },
        },
        fileParallelism: false,
        server: {
            deps: {
                inline: [/@aztec\/accounts/],
            },
        },
    },
});
//# sourceMappingURL=vitest.config.js.map