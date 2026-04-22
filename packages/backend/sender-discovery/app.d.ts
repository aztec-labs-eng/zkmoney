import type { Express } from "express";
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js";
import { DeviceKeyStore } from "./src/stores/DeviceKeyStore.js";
export interface AppConfig {
    appAttestEnabled?: boolean;
    rateLimit?: boolean;
    network?: string;
}
export declare function createApp(config?: AppConfig): {
    app: Express;
    deviceKeyStore: DeviceKeyStore;
    appAttestVerifier: AppAttestVerifier;
};
export default createApp;
//# sourceMappingURL=app.d.ts.map