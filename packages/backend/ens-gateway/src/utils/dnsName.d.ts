/**
 * DNS Name Parser
 *
 * Parses DNS wire-format encoded names as used by ENS (RFC 1035 section 3.1).
 * Format: length-prefixed labels terminated by a zero byte.
 * Example: \x05alice\x02zk\x05money\x00 → ["alice", "zk", "money"]
 */
/**
 * Parse a DNS wire-format encoded name into labels.
 *
 * @param data Hex-encoded DNS name (e.g. "0x05616c696365027a6b056d6f6e657900")
 * @returns Array of labels (e.g. ["alice", "zk", "money"])
 */
export declare function parseDnsName(data: `0x${string}`): string[];
/**
 * Extract the username (first label) from a DNS-encoded name.
 *
 * For `alice.zk.money`, returns "alice".
 *
 * @param data Hex-encoded DNS name
 * @returns The first label (username)
 */
export declare function extractUsername(data: `0x${string}`): string;
/**
 * Encode a DNS name into a hex string.
 *
 * @param name The DNS name to encode
 * @returns The hex-encoded DNS name
 */
export declare function dnsEncodeName(name: string): `0x${string}`;
export declare function buildCcipCallData(username: string): `0x${string}`;
//# sourceMappingURL=dnsName.d.ts.map