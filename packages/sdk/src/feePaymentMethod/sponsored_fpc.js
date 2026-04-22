import { Fr } from "@aztec/foundation/curves/bn254";
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract";
import { SPONSORED_FPC_SALT } from "@aztec/constants";
import { SponsoredFPCContract } from "@aztec/noir-contracts.js/SponsoredFPC";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
export async function getSponsoredFeePaymentMethod(pxe) {
    const paymentContract = await getDeployedSponsoredFPCAddress(pxe);
    return new SponsoredFeePaymentMethod(paymentContract);
}
export async function getSponsoredFPCInstance() {
    return await getContractInstanceFromInstantiationParams(SponsoredFPCContract.artifact, {
        salt: new Fr(SPONSORED_FPC_SALT),
    });
}
export async function getSponsoredFPCAddress() {
    return (await getSponsoredFPCInstance()).address;
}
export async function getDeployedSponsoredFPCAddress(pxe) {
    const fpc = await getSponsoredFPCAddress();
    const contracts = await pxe.getContracts();
    if (!contracts.find((c) => c.equals(fpc))) {
        throw new Error("SponsoredFPC not deployed.");
    }
    return fpc;
}
//# sourceMappingURL=sponsored_fpc.js.map