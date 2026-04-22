/**
 * Domain magic for recipientHash computation
 * "OBSIDION_BRIDGE\0" = 16 bytes
 * Must match BridgePolicy.sol and L2 bridge contract
 */
export declare const DOMAIN_MAGIC: Uint8Array<ArrayBuffer>;
/**
 * Domain magic as hex string for Solidity compatibility
 */
export declare const DOMAIN_MAGIC_HEX: "0x4f4253494449f4e5f4252494447450";
/**
 * BIP-44 derivation path prefix for L1 deposit addresses
 * m/44'/60'/0'/0/{index}
 */
export declare const L1_DERIVATION_PATH_PREFIX = "m/44'/60'/0'/0/";
export declare const DEPOSIT_TO_AZTEC_EVENT: {
    readonly type: "event";
    readonly name: "DepositToAztec";
    readonly inputs: readonly [{
        readonly name: "recipientHash";
        readonly type: "bytes32";
        readonly indexed: true;
    }, {
        readonly name: "amount";
        readonly type: "uint256";
        readonly indexed: false;
    }, {
        readonly name: "key";
        readonly type: "bytes32";
        readonly indexed: false;
    }, {
        readonly name: "index";
        readonly type: "uint256";
        readonly indexed: false;
    }];
};
export declare const BALANCE_OF_ABI: readonly [{
    readonly name: "balanceOf";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "account";
        readonly type: "address";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "uint256";
    }];
    readonly stateMutability: "view";
}];
//# sourceMappingURL=constants.d.ts.map