// Simple logger utility that can be silenced via environment variable
const SILENT_MODE = process.env.SILENT_MODE === "true" || process.env.NODE_ENV === "test";
export const logger = {
    log: (...args) => {
        if (!SILENT_MODE) {
            console.log(...args);
        }
    },
    error: (...args) => {
        if (!SILENT_MODE) {
            console.error(...args);
        }
    },
    warn: (...args) => {
        if (!SILENT_MODE) {
            console.warn(...args);
        }
    },
};
//# sourceMappingURL=logger.js.map