import { Fr } from "@aztec/aztec.js/fields";
export type Witness = (Fr | number)[];
export declare function padWitness(witness: Witness): Witness;
export declare function padDeploymentArgs(args: Buffer | Fr[]): Fr[];
export declare function padFrArray(array: Fr[], len: number): Fr[];
export declare function padArray(array: any[], len: number, value: any): any[];
//# sourceMappingURL=padder.d.ts.map