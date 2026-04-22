import * as fs from "fs";
import * as path from "path";
// This is simple MVP before we commit to a DB
class PaylinkStore {
    static paylinks = new Map();
    static network = process.env.NETWORK || "sandbox";
    static dataDir = path.join(process.cwd(), "data", PaylinkStore.network);
    static dataFile = path.join(PaylinkStore.dataDir, "paylinks.json");
    static initialized = false;
    static saveToDisk() {
        if (!fs.existsSync(this.dataDir)) {
            fs.mkdirSync(this.dataDir, { recursive: true });
        }
        const paylinkData = {};
        for (const [hash, data] of this.paylinks.entries()) {
            paylinkData[hash] = data;
        }
        fs.writeFileSync(this.dataFile, JSON.stringify(paylinkData, null, 2));
        console.log("Paylink data saved to disk");
    }
    static loadFromDisk() {
        try {
            if (!fs.existsSync(this.dataDir)) {
                fs.mkdirSync(this.dataDir, { recursive: true });
                this.initialized = true;
                return;
            }
            if (fs.existsSync(this.dataFile)) {
                const fileData = JSON.parse(fs.readFileSync(this.dataFile, "utf8"));
                for (const [hash, data] of Object.entries(fileData)) {
                    this.paylinks.set(hash, data);
                }
                console.log(`Loaded ${this.paylinks.size} paylinks from disk`);
            }
            this.initialized = true;
        }
        catch (error) {
            console.error("Error loading paylink data from disk:", error);
            this.initialized = true;
        }
    }
    static ensureInitialized() {
        if (!this.initialized) {
            this.loadFromDisk();
        }
    }
    static storePaylink(hash, encryptedData) {
        this.ensureInitialized();
        console.log(`Storing paylink with hash: ${hash}`);
        this.paylinks.set(hash, {
            encryptedData,
            timestamp: Date.now(),
        });
        this.saveToDisk();
    }
    static getPaylink(hash) {
        this.ensureInitialized();
        console.log(`Retrieving paylink with hash: ${hash}`);
        const data = this.paylinks.get(hash);
        if (!data) {
            console.log(`No paylink found for hash: ${hash}`);
            return null;
        }
        console.log(`Found paylink for hash: ${hash}`);
        return data.encryptedData;
    }
    static hasPaylink(hash) {
        this.ensureInitialized();
        return this.paylinks.has(hash);
    }
    static getCount() {
        this.ensureInitialized();
        return this.paylinks.size;
    }
    // For testing: clear all paylinks
    static clearAll() {
        this.paylinks.clear();
        this.initialized = false;
        // Also remove disk file if it exists
        if (fs.existsSync(this.dataFile)) {
            fs.unlinkSync(this.dataFile);
        }
    }
}
export default PaylinkStore;
//# sourceMappingURL=paylinkStore.js.map