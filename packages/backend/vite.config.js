import { defineConfig } from "vitest/config";
import path from "path";
export default defineConfig({
    resolve: {
        alias: {
            "@obsidion/sdk": path.resolve(__dirname, "../sdk/dist/index.js"),
        },
    },
    test: {
        include: ["**/*.test.{js,ts}"],
        hookTimeout: 9999999,
        testTimeout: 9999999,
        deps: {
            inline: [/@zkpassport\/utils/, /@obsidion\/sdk/],
        },
        server: {
            deps: {
                inline: [/@aztec\/accounts/],
            },
        },
    },
});
//# sourceMappingURL=vite.config.js.map