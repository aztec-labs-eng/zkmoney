export type PayToEmailCreateTransactionResult = {
  tx: any; // The transaction object
  txHash: string;
  escrowSecret: string;
  senderAddress: string;
  partialAddress: string;
  email: string;
  txPromise: Promise<{ txHash: string }>;
} 