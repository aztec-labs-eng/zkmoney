import { defineConfig } from "vitest/config";
export default defineConfig({
    test: {
        globals: true,
        environment: "node",
        testTimeout: 300000, // 5 minutes for integration tests
        hookTimeout: 300000,
        teardownTimeout: 300000,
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