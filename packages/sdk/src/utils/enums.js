// Enums for transaction types
export var TokenActionEnum;
(function (TokenActionEnum) {
    TokenActionEnum["SEND"] = "send";
    TokenActionEnum["SHIELD"] = "shield";
    TokenActionEnum["UNSHIELD"] = "unshield";
    TokenActionEnum["REDEEM"] = "redeem";
    TokenActionEnum["MINT"] = "mint";
    TokenActionEnum["BURN"] = "burn";
    TokenActionEnum["EMPTY"] = "";
})(TokenActionEnum || (TokenActionEnum = {}));
export var EmailPaymentActionEnum;
(function (EmailPaymentActionEnum) {
    EmailPaymentActionEnum["PAY"] = "Pay To Email";
    EmailPaymentActionEnum["CLAIM"] = "Claim With Email";
    EmailPaymentActionEnum["CLAIM_BACK"] = "Claim Back";
    EmailPaymentActionEnum["REFUNDED"] = "Refunded";
    EmailPaymentActionEnum["CLAIMED"] = "Claimed";
})(EmailPaymentActionEnum || (EmailPaymentActionEnum = {}));
export var TransactionStatusEnum;
(function (TransactionStatusEnum) {
    TransactionStatusEnum["PENDING"] = "pending";
    TransactionStatusEnum["SUCCESS"] = "success";
    TransactionStatusEnum["FAILED"] = "failed";
})(TransactionStatusEnum || (TransactionStatusEnum = {}));
export var QueueStatus;
(function (QueueStatus) {
    QueueStatus["PENDING"] = "pending";
    QueueStatus["INITIALIZING"] = "initializing";
    QueueStatus["SIGNING"] = "signing";
    QueueStatus["PROVING"] = "proving";
    QueueStatus["SIMULATING"] = "simulating";
    QueueStatus["PROVING_AND_SENDING"] = "proving and sending";
    QueueStatus["CONSTRUCTING"] = "constructing";
    QueueStatus["CHECKING"] = "checking";
    QueueStatus["MINING"] = "mining";
    QueueStatus["SENDING"] = "sending";
    QueueStatus["SUCCESS"] = "success";
    QueueStatus["FAILED"] = "failed";
})(QueueStatus || (QueueStatus = {}));
export var TransactionProgress;
(function (TransactionProgress) {
    TransactionProgress[TransactionProgress["PENDING"] = 0] = "PENDING";
    TransactionProgress[TransactionProgress["INITIALIZING"] = 10] = "INITIALIZING";
    TransactionProgress[TransactionProgress["SIGNING"] = 15] = "SIGNING";
    TransactionProgress[TransactionProgress["SIMULATING"] = 20] = "SIMULATING";
    TransactionProgress[TransactionProgress["CONSTRUCTING"] = 30] = "CONSTRUCTING";
    TransactionProgress[TransactionProgress["PROVING_AND_SENDING"] = 40] = "PROVING_AND_SENDING";
    TransactionProgress[TransactionProgress["MINING"] = 80] = "MINING";
    TransactionProgress[TransactionProgress["SUCCESS"] = 100] = "SUCCESS";
    TransactionProgress[TransactionProgress["FAILED"] = 100] = "FAILED";
})(TransactionProgress || (TransactionProgress = {}));
export var OtherActionEnum;
(function (OtherActionEnum) {
    OtherActionEnum["FAUCET"] = "faucet";
    OtherActionEnum["CONTRACT_CALL"] = "contract_call";
})(OtherActionEnum || (OtherActionEnum = {}));
export var Visibility;
(function (Visibility) {
    Visibility["PUBLIC"] = "public";
    Visibility["PRIVATE"] = "private";
})(Visibility || (Visibility = {}));
//# sourceMappingURL=enums.js.map