/**
 * DNS Name Parser
 *
 * Parses DNS wire-format encoded names as used by ENS (RFC 1035 section 3.1).
 * Format: length-prefixed labels terminated by a zero byte.
 * Example: \x05alice\x02zk\x05money\x00 → ["alice", "zk", "money"]
 */
import { encodeAbiParameters } from "viem";
/**
 * Parse a DNS wire-format encoded name into labels.
 *
 * @param data Hex-encoded DNS name (e.g. "0x05616c696365027a6b056d6f6e657900")
 * @returns Array of labels (e.g. ["alice", "zk", "money"])
 */
export function parseDnsName(data) {
    const bytes = hexToBytes(data);
    const labels = [];
    let offset = 0;
    while (offset < bytes.length) {
        const length = bytes[offset];
        if (length === 0)
            break;
        offset += 1;
        if (offset + length > bytes.length) {
            throw new Error(`DNS name truncated at offset ${offset}`);
        }
        const label = new TextDecoder().decode(bytes.slice(offset, offset + length));
        labels.push(label);
        offset += length;
    }
    return labels;
}
/**
 * Extract the username (first label) from a DNS-encoded name.
 *
 * For `alice.zk.money`, returns "alice".
 *
 * @param data Hex-encoded DNS name
 * @returns The first label (username)
 */
export function extractUsername(data) {
    const labels = parseDnsName(data);
    if (labels.length === 0) {
        throw new Error("Empty DNS name");
    }
    return labels[0];
}
function hexToBytes(hex) {
    const clean = hex.slice(2);
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
}
/**
 * Encode a DNS name into a hex string.
 *
 * @param name The DNS name to encode
 * @returns The hex-encoded DNS name
 */
// Test util
export function dnsEncodeName(name) {
    const labels = name.split(".");
    let hex = "";
    for (const label of labels) {
        hex += label.length.toString(16).padStart(2, "0");
        hex += Buffer.from(label).toString("hex");
    }
    hex += "00"; // null terminator
    return `0x${hex}`;
}
export function buildCcipCallData(username) {
    const dnsName = dnsEncodeName(`${username}.zk.money`);
    // addr(bytes32) selector + dummy namehash
    const innerData = "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000";
    return encodeAbiParameters([
        { type: "bytes", name: "name" },
        { type: "bytes", name: "data" },
    ], [dnsName, innerData]);
}
//# sourceMappingURL=dnsName.js.map