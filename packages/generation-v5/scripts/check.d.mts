export declare const dist: string
export declare function pinnedManifest(): string
export declare function readBundle(
  dir?: string,
): { files: Map<string, string>; manifestSha256: string } | undefined
