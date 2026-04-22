import { vi } from "vitest";
vi.mock("@aztec/aztec.js/node", async () => {
    return {
        createAztecNodeClient: vi.fn(),
        AztecNode: {},
    };
});
vi.mock("@aztec/stdlib/aztec-address", async () => {
    return {
        AztecAddress: {
            fromString: vi.fn((str) => ({ toString: () => str })),
        },
    };
});
// Mock environment variables
process.env.MAILGUN_API_KEY = "test-api-key";
process.env.AZTEC_NODE_URL = "http://localhost:8080";
// Mock Mailgun client
vi.mock("mailgun.js", () => {
    return {
        Mailgun: class {
            constructor() { }
            client = () => ({
                messages: {
                    create: vi.fn().mockResolvedValue({ id: "test-email-id" }),
                },
            });
        },
    };
});
//# sourceMappingURL=setup.js.map