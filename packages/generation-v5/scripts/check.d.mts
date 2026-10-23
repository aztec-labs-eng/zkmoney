export declare const dist: string
export declare const boundaryFile: string
export declare const protocol: number
export declare const assetName: string
export declare function readBundle(
  dir?: string,
): { files: Map<string, string>; walletCommit: string; protocol: number } | undefined
