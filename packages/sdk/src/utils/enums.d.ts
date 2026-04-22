export declare enum TokenActionEnum {
    SEND = "send",
    SHIELD = "shield",
    UNSHIELD = "unshield",
    REDEEM = "redeem",
    MINT = "mint",
    BURN = "burn",
    EMPTY = ""
}
export declare enum EmailPaymentActionEnum {
    PAY = "Pay To Email",
    CLAIM = "Claim With Email",
    CLAIM_BACK = "Claim Back",
    REFUNDED = "Refunded",
    CLAIMED = "Claimed"
}
export declare enum TransactionStatusEnum {
    PENDING = "pending",
    SUCCESS = "success",
    FAILED = "failed"
}
export declare enum QueueStatus {
    PENDING = "pending",
    INITIALIZING = "initializing",
    SIGNING = "signing",
    PROVING = "proving",
    SIMULATING = "simulating",
    PROVING_AND_SENDING = "proving and sending",
    CONSTRUCTING = "constructing",
    CHECKING = "checking",
    MINING = "mining",
    SENDING = "sending",
    SUCCESS = "success",
    FAILED = "failed"
}
export declare enum TransactionProgress {
    PENDING = 0,
    INITIALIZING = 10,
    SIGNING = 15,
    SIMULATING = 20,
    CONSTRUCTING = 30,
    PROVING_AND_SENDING = 40,
    MINING = 80,
    SUCCESS = 100,
    FAILED = 100
}
export declare enum OtherActionEnum {
    FAUCET = "faucet",
    CONTRACT_CALL = "contract_call"
}
export declare enum Visibility {
    PUBLIC = "public",
    PRIVATE = "private"
}
//# sourceMappingURL=enums.d.ts.map