import { describe, expect, it } from "vitest";
import { keccak256, encodePacked, encodeAbiParameters, recoverAddress } from "viem";
import { normalize } from "viem/ens";
import { dnsEncodeName, extractUsername, parseDnsName } from "../../src/utils/dnsName.js";
import { SigningService } from "../../src/services/SigningService.js";
describe("dnsName", () => {
    it("should parse a DNS name", () => {
        const names = ["alice.zk.money", "bob.zk.money", "charlie.zk.money", "dav1d9casjbvsdf.zk.money"];
        for (const name of names) {
            const normalized = normalize(name);
            const encoded = dnsEncodeName(normalized);
            const parsed = parseDnsName(encoded);
            const nameParts = name.split(".");
            const name2 = extractUsername(encoded);
            expect(name2).toEqual(nameParts[0]);
            expect(parsed).toEqual(nameParts);
            expect(dnsEncodeName(parsed.join("."))).toEqual(encoded);
        }
    });
    it("empty first label yields no labels and extractUsername throws", () => {
        const encoded = dnsEncodeName(".zk.money");
        expect(parseDnsName(encoded)).toEqual([]);
        expect(() => extractUsername(encoded)).toThrow("Empty DNS name");
    });
    it("truncated DNS data throws", () => {
        expect(() => parseDnsName("0x05616263")).toThrow("truncated");
    });
});
describe("ENSIP-15 normalization", () => {
    // These tests verify that ENSIP-15 normalized names work correctly
    // through our DNS encoding/decoding pipeline.
    describe("case folding", () => {
        it("normalizes uppercase ASCII to lowercase", () => {
            expect(normalize("Alice.eth")).toBe("alice.eth");
            expect(normalize("BOB.ETH")).toBe("bob.eth");
            expect(normalize("ChArLiE.zk.money")).toBe("charlie.zk.money");
        });
        it("normalized names round-trip through DNS encoding", () => {
            const name = normalize("Alice.zk.money");
            const encoded = dnsEncodeName(name);
            const parsed = parseDnsName(encoded);
            expect(parsed.join(".")).toBe("alice.zk.money");
            expect(extractUsername(encoded)).toBe("alice");
        });
    });
    describe("label separators", () => {
        it("only ASCII period (U+002E) is a valid separator", () => {
            expect(normalize("alice.eth")).toBe("alice.eth");
        });
        it("rejects IDEOGRAPHIC FULL STOP (U+3002)", () => {
            expect(() => normalize("alice\u3002eth")).toThrow();
        });
        it("rejects FULLWIDTH FULL STOP (U+FF0E)", () => {
            expect(() => normalize("alice\uFF0Eeth")).toThrow();
        });
        it("rejects HALFWIDTH IDEOGRAPHIC FULL STOP (U+FF61)", () => {
            expect(() => normalize("alice\uFF61eth")).toThrow();
        });
    });
    describe("hyphen rules", () => {
        it("allows hyphens in valid positions", () => {
            expect(normalize("ab-c.eth")).toBe("ab-c.eth");
            expect(normalize("a-b-c.eth")).toBe("a-b-c.eth");
        });
        it("maps en-dash and em-dash to hyphen-minus", () => {
            expect(normalize("a\u2013b.eth")).toBe("a-b.eth");
            expect(normalize("a\u2014b.eth")).toBe("a-b.eth");
        });
        it("rejects labels where 3rd and 4th chars are both hyphens", () => {
            expect(() => normalize("xn--abc.eth")).toThrow();
            expect(() => normalize("ab--c.eth")).toThrow();
        });
    });
    describe("underscore rules", () => {
        it("allows underscores at the start of a label", () => {
            expect(normalize("_abc.eth")).toBe("_abc.eth");
            expect(normalize("__abc.eth")).toBe("__abc.eth");
        });
        it("rejects underscores not at the start", () => {
            expect(() => normalize("ab_c.eth")).toThrow();
            expect(() => normalize("abc_.eth")).toThrow();
        });
    });
    describe("emoji handling", () => {
        it("accepts fully-qualified emoji", () => {
            const name = normalize("🐸.eth");
            expect(name).toContain("🐸");
            expect(name).toContain(".eth");
        });
        it("emoji names break dnsEncodeName (uses .length not byte length)", () => {
            // Known limitation: dnsEncodeName uses JS string .length (char count)
            // instead of UTF-8 byte length. Emoji like 🐸 are 4 UTF-8 bytes but
            // .length reports 2 (surrogate pair), so the DNS length byte is wrong.
            const name = normalize("🐸.eth");
            const encoded = dnsEncodeName(name);
            expect(() => parseDnsName(encoded)).toThrow("truncated");
        });
        it("accepts ZWJ emoji sequences", () => {
            const name = normalize("👨‍💻.eth");
            expect(name).toContain(".eth");
        });
        it("accepts emoji with skin tone modifiers", () => {
            const name = normalize("👍🏽.eth");
            expect(name).toContain(".eth");
        });
        it("accepts flag emoji sequences", () => {
            const name = normalize("🇺🇸.eth");
            expect(name).toContain(".eth");
        });
        it("does not treat bare digits as emoji", () => {
            expect(normalize("123.eth")).toBe("123.eth");
        });
    });
    describe("Unicode NFC normalization", () => {
        it("normalizes decomposed characters to composed form", () => {
            // "e" + combining acute (U+0301) → "é" (U+00E9)
            expect(normalize("e\u0301.eth")).toBe("\u00E9.eth");
        });
        it("normalizes decomposed a + combining grave", () => {
            // "a" + combining grave (U+0300) → "à" (U+00E0)
            expect(normalize("a\u0300.eth")).toBe("\u00E0.eth");
        });
        it("composed and decomposed produce same DNS encoding", () => {
            const composed = normalize("\u00E9.eth");
            const decomposed = normalize("e\u0301.eth");
            expect(composed).toBe(decomposed);
            expect(dnsEncodeName(composed)).toBe(dnsEncodeName(decomposed));
        });
    });
    describe("disallowed characters", () => {
        it("rejects zero-width joiner outside emoji context", () => {
            expect(() => normalize("a\u200Db.eth")).toThrow();
        });
        it("rejects zero-width non-joiner", () => {
            expect(() => normalize("a\u200Cb.eth")).toThrow();
        });
        it("rejects whitespace in labels", () => {
            expect(() => normalize("alice bob.eth")).toThrow();
        });
        it("rejects control characters", () => {
            expect(() => normalize("alice\x00.eth")).toThrow();
            expect(() => normalize("alice\x7F.eth")).toThrow();
        });
        it("rejects brackets and parentheses", () => {
            expect(() => normalize("alice(1).eth")).toThrow();
            expect(() => normalize("alice[1].eth")).toThrow();
        });
    });
    describe("combining marks", () => {
        it("rejects labels starting with a combining mark", () => {
            expect(() => normalize("\u0300abc.eth")).toThrow();
        });
    });
    describe("confusable / mixed-script detection", () => {
        it("rejects mixed Latin and Cyrillic (homograph attack)", () => {
            // Cyrillic "а" (U+0430) mixed with Latin "bc"
            expect(() => normalize("\u0430bc.eth")).toThrow();
        });
        it("accepts pure Cyrillic labels", () => {
            const name = normalize("алиса.eth");
            expect(name).toBe("алиса.eth");
        });
    });
    describe("fenced characters", () => {
        it("rejects fenced character at start of label", () => {
            expect(() => normalize("\u2044abc.eth")).toThrow();
        });
        it("rejects fenced character at end of label", () => {
            expect(() => normalize("abc\u2044.eth")).toThrow();
        });
    });
    describe("dollar sign and special ASCII", () => {
        it("allows dollar sign in labels", () => {
            expect(normalize("$abc.eth")).toBe("$abc.eth");
        });
        it("allows pure numeric labels", () => {
            expect(normalize("123.eth")).toBe("123.eth");
            expect(normalize("000.eth")).toBe("000.eth");
        });
    });
    describe("normalized names through full DNS pipeline", () => {
        it("ASCII-only normalized names encode and decode correctly", () => {
            const names = ["alice.eth", "$100.eth", "_dmarc.eth", "123.eth", "ab-c.eth"];
            for (const rawName of names) {
                const name = normalize(rawName);
                const encoded = dnsEncodeName(name);
                const decoded = parseDnsName(encoded);
                expect(decoded.join(".")).toBe(name);
            }
        });
        it("dnsEncodeName uses .length not byte length (multi-byte bug)", () => {
            // Known bug: dnsEncodeName uses JS .length for the DNS length byte,
            // but DNS wire format requires UTF-8 byte length. For multi-byte chars
            // (é = 2 bytes, Cyrillic = 2 bytes, emoji = 4 bytes) the length byte
            // is too small, causing parseDnsName to truncate or misparse.
            const name = normalize("\u00E9.eth"); // "é" — 1 JS char, 2 UTF-8 bytes
            const encoded = dnsEncodeName(name);
            const firstLengthByte = parseInt(encoded.slice(2, 4), 16);
            expect(firstLengthByte).toBe(1); // BUG: reports 1, should be 2
            // Cyrillic label also affected
            const cyrillic = normalize("алиса.eth");
            const cyrEncoded = dnsEncodeName(cyrillic);
            const cyrLenByte = parseInt(cyrEncoded.slice(2, 4), 16);
            const cyrByteLen = Buffer.from("алиса").length;
            expect(cyrLenByte).toBe(5); // BUG: reports 5 (char count), actual bytes = 10
            expect(cyrLenByte).not.toBe(cyrByteLen);
        });
    });
});
describe("SigningService", () => {
    const resolverAddress = "0x1111111111111111111111111111111111111111";
    const depositAddress = "0x2222222222222222222222222222222222222222";
    const expires = 1700000000n;
    const extraData = "0xdeadbeef";
    const mockGatewayConfig = {
        signerPrivateKey: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
        l1RpcUrl: "http://localhost:8545",
        l1ChainId: 31337n,
        rollupId: "420",
        factoryAddress: "0x1111111111111111111111111111111111111111",
        portalAddress: "0x2222222222222222222222222222222222222222",
        tokenAddress: "0x3333333333333333333333333333333333333333",
        relayerUrl: "http://localhost:3457",
        resolverAddress,
        port: 0,
        responseTtl: 300,
        sweepPollInterval: 999_999_999,
        sweepStaleAfterMs: 999_999_999,
        sweepReconcileInterval: 999_999_999,
        APP_ATTEST_ENABLED: false,
        IS_TEST_MODE: true,
        TAG_RESOLVER_ONLY: false,
    };
    const signingService = new SigningService(mockGatewayConfig);
    function computeMessageHash(resolver, data, deposit, exp) {
        return keccak256(encodePacked(["address", "bytes", "address", "uint64"], [resolver, data, deposit, exp]));
    }
    it("produces a valid 65-byte signature", async () => {
        const sig = await signingService.sign(extraData, depositAddress, expires);
        expect(sig).toMatch(/^0x[0-9a-f]{130}$/i);
    });
    it("signature recovers to the correct signer", async () => {
        const sig = await signingService.sign(extraData, depositAddress, expires);
        const messageHash = computeMessageHash(resolverAddress, extraData, depositAddress, expires);
        // EIP-191 prefix to match signMessage({ message: { raw } })
        const prefixed = keccak256(encodePacked(["string", "bytes32"], ["\x19Ethereum Signed Message:\n32", messageHash]));
        const recovered = await recoverAddress({ hash: prefixed, signature: sig });
        expect(recovered.toLowerCase()).toBe(signingService.signerAddress.toLowerCase());
    });
    it("tampered depositAddress fails verification", async () => {
        const sig = await signingService.sign(extraData, depositAddress, expires);
        const tamperedDeposit = "0x3333333333333333333333333333333333333333";
        const messageHash = computeMessageHash(resolverAddress, extraData, tamperedDeposit, expires);
        const prefixed = keccak256(encodePacked(["string", "bytes32"], ["\x19Ethereum Signed Message:\n32", messageHash]));
        const recovered = await recoverAddress({ hash: prefixed, signature: sig });
        expect(recovered.toLowerCase()).not.toBe(signingService.signerAddress.toLowerCase());
    });
    it("tampered extraData fails verification", async () => {
        const sig = await signingService.sign(extraData, depositAddress, expires);
        const tamperedData = "0xcafebabe";
        const messageHash = computeMessageHash(resolverAddress, tamperedData, depositAddress, expires);
        const prefixed = keccak256(encodePacked(["string", "bytes32"], ["\x19Ethereum Signed Message:\n32", messageHash]));
        const recovered = await recoverAddress({ hash: prefixed, signature: sig });
        expect(recovered.toLowerCase()).not.toBe(signingService.signerAddress.toLowerCase());
    });
    it("full roundtrip with DNS-encoded callData", async () => {
        const dnsName = dnsEncodeName("alice.zk.money");
        const innerData = "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000";
        const ccipCallData = encodeAbiParameters([
            { type: "bytes", name: "name" },
            { type: "bytes", name: "data" },
        ], [dnsName, innerData]);
        const sig = await signingService.sign(ccipCallData, depositAddress, expires);
        const messageHash = computeMessageHash(resolverAddress, ccipCallData, depositAddress, expires);
        const prefixed = keccak256(encodePacked(["string", "bytes32"], ["\x19Ethereum Signed Message:\n32", messageHash]));
        const recovered = await recoverAddress({ hash: prefixed, signature: sig });
        expect(recovered.toLowerCase()).toBe(signingService.signerAddress.toLowerCase());
    });
});
//# sourceMappingURL=dnsName.test.js.map