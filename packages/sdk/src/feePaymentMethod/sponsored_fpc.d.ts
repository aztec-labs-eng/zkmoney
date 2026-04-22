import { ContractInstanceWithAddress } from "@aztec/stdlib/contract";
import { PXE } from "@aztec/pxe/client/lazy";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
export declare function getSponsoredFeePaymentMethod(pxe: PXE): Promise<SponsoredFeePaymentMethod>;
export declare function getSponsoredFPCInstance(): Promise<ContractInstanceWithAddress>;
export declare function getSponsoredFPCAddress(): Promise<AztecAddress>;
export declare function getDeployedSponsoredFPCAddress(pxe: PXE): Promise<AztecAddress>;
//# sourceMappingURL=sponsored_fpc.d.ts.map