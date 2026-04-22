import { defineConfig } from "vitest/config";
export default defineConfig({
    test: {
        environment: "node",
        globals: true,
        setupFiles: ["./src/test/setup.ts"],
        globalSetup: ["test/globalSetup.ts"],
        include: ["test/**/*.test.ts"],
        exclude: ["**/node_modules/**", "**/dist/**"],
    },
});
//# sourceMappingURL=vitest.config.js.map