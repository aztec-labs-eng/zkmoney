/**
 * Contract ABIs for the L1 bridge
 * These should be generated from compiled contracts, but we define them manually here
 */
export declare const BridgePolicyAbi: readonly [{
    readonly name: "recipientHash";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes32";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "initialized";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bool";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "policyAddress";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "admin";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "allowedPortals";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bool";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "setPortalAllowed";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "portal";
        readonly type: "address";
    }, {
        readonly name: "allowed";
        readonly type: "bool";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "computeRecipientHash";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_portal";
        readonly type: "address";
    }, {
        readonly name: "_recipient";
        readonly type: "bytes32";
    }, {
        readonly name: "_derivationIndex";
        readonly type: "uint64";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes32";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "initRecipientHash";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_recipientHash";
        readonly type: "bytes32";
    }, {
        readonly name: "userSignature";
        readonly type: "bytes";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "sweepToAztec";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "portal";
        readonly type: "address";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "Initialized";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "eoa";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "recipientHash";
        readonly type: "bytes32";
        readonly indexed: false;
    }];
}, {
    readonly name: "SweptToAztec";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "eoa";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "portal";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "amount";
        readonly type: "uint256";
        readonly indexed: false;
    }, {
        readonly name: "recipientHash";
        readonly type: "bytes32";
        readonly indexed: false;
    }];
}, {
    readonly name: "PortalAllowlistUpdated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "portal";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "allowed";
        readonly type: "bool";
        readonly indexed: false;
    }];
}];
export declare const ObsidionTokenPortalAbi: readonly [{
    readonly name: "CONSTANT_SECRET_HASH";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes32";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "registry";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "underlying";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "l2Bridge";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes32";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "rollup";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "inbox";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "rollupVersion";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "uint256";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "depositToAztec";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "recipientHash";
        readonly type: "bytes32";
    }, {
        readonly name: "amount";
        readonly type: "uint256";
    }];
    readonly outputs: readonly [{
        readonly name: "key";
        readonly type: "bytes32";
    }, {
        readonly name: "index";
        readonly type: "uint256";
    }];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "initialized";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bool";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "paused";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bool";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "DepositToAztec";
    readonly type: "event";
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
}, {
    readonly name: "AlreadyInitialized";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "NotInitialized";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "NotAdmin";
    readonly type: "error";
    readonly inputs: readonly [];
}];
export declare const StealthDepositFactoryAbi: readonly [{
    readonly name: "deploy";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "salt";
        readonly type: "bytes32";
    }, {
        readonly name: "recipientHash";
        readonly type: "bytes32";
    }, {
        readonly name: "refundAddress";
        readonly type: "address";
    }, {
        readonly name: "token";
        readonly type: "address";
    }, {
        readonly name: "portal";
        readonly type: "address";
    }];
    readonly outputs: readonly [{
        readonly name: "addr";
        readonly type: "address";
    }];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "computeAddress";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "salt";
        readonly type: "bytes32";
    }, {
        readonly name: "recipientHash";
        readonly type: "bytes32";
    }, {
        readonly name: "refundAddress";
        readonly type: "address";
    }, {
        readonly name: "token";
        readonly type: "address";
    }, {
        readonly name: "portal";
        readonly type: "address";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "computeSalt";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "recipientHash";
        readonly type: "bytes32";
    }, {
        readonly name: "refundAddress";
        readonly type: "address";
    }, {
        readonly name: "token";
        readonly type: "address";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes32";
    }];
    readonly stateMutability: "pure";
}, {
    readonly name: "StealthDepositDeployed";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "depositAddress";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "recipientHash";
        readonly type: "bytes32";
        readonly indexed: true;
    }, {
        readonly name: "refundAddress";
        readonly type: "address";
        readonly indexed: false;
    }, {
        readonly name: "token";
        readonly type: "address";
        readonly indexed: false;
    }, {
        readonly name: "portal";
        readonly type: "address";
        readonly indexed: false;
    }];
}];
export declare const StealthDepositAbi: readonly [{
    readonly name: "refundAddress";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "recover";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_token";
        readonly type: "address";
    }, {
        readonly name: "_amount";
        readonly type: "uint256";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "recoverETH";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}];
export declare const ObsidionStealthResolverAbi: readonly [{
    readonly name: "resolve";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "name";
        readonly type: "bytes";
    }, {
        readonly name: "data";
        readonly type: "bytes";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "resolveWithProof";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "response";
        readonly type: "bytes";
    }, {
        readonly name: "extraData";
        readonly type: "bytes";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bytes";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "admin";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "signer";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "address";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "maxResponseAge";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "uint256";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "getGatewayURLs";
    readonly type: "function";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "string[]";
    }];
    readonly stateMutability: "view";
}, {
    readonly name: "setSigner";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_signer";
        readonly type: "address";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "setGatewayURLs";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_urls";
        readonly type: "string[]";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "setMaxResponseAge";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_maxAge";
        readonly type: "uint256";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "transferAdmin";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "_newAdmin";
        readonly type: "address";
    }];
    readonly outputs: readonly [];
    readonly stateMutability: "nonpayable";
}, {
    readonly name: "supportsInterface";
    readonly type: "function";
    readonly inputs: readonly [{
        readonly name: "interfaceId";
        readonly type: "bytes4";
    }];
    readonly outputs: readonly [{
        readonly name: "";
        readonly type: "bool";
    }];
    readonly stateMutability: "pure";
}, {
    readonly name: "SignerUpdated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "oldSigner";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "newSigner";
        readonly type: "address";
        readonly indexed: true;
    }];
}, {
    readonly name: "GatewayURLsUpdated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "urls";
        readonly type: "string[]";
        readonly indexed: false;
    }];
}, {
    readonly name: "MaxResponseAgeUpdated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "oldAge";
        readonly type: "uint256";
        readonly indexed: false;
    }, {
        readonly name: "newAge";
        readonly type: "uint256";
        readonly indexed: false;
    }];
}, {
    readonly name: "AdminTransferred";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly name: "oldAdmin";
        readonly type: "address";
        readonly indexed: true;
    }, {
        readonly name: "newAdmin";
        readonly type: "address";
        readonly indexed: true;
    }];
}, {
    readonly name: "OffchainLookup";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly name: "sender";
        readonly type: "address";
    }, {
        readonly name: "urls";
        readonly type: "string[]";
    }, {
        readonly name: "callData";
        readonly type: "bytes";
    }, {
        readonly name: "callbackFunction";
        readonly type: "bytes4";
    }, {
        readonly name: "extraData";
        readonly type: "bytes";
    }];
}, {
    readonly name: "InvalidSignature";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "ResponseExpired";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "NotAdmin";
    readonly type: "error";
    readonly inputs: readonly [];
}];
export type BridgePolicyContract = typeof BridgePolicyAbi;
export type ObsidionTokenPortalContract = typeof ObsidionTokenPortalAbi;
export type StealthDepositFactoryContract = typeof StealthDepositFactoryAbi;
export type StealthDepositContract = typeof StealthDepositAbi;
export type ObsidionStealthResolverContract = typeof ObsidionStealthResolverAbi;
//# sourceMappingURL=index.d.ts.map