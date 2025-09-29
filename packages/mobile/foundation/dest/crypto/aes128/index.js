import { Buffer } from 'buffer';
import { BarretenbergSyncTest } from "bb-rn.js";
/**
 * AES-128-CBC encryption/decryption.
 */
export class Aes128 {
    /**
     * Encrypt a buffer using AES-128-CBC.
     * @param data - Data to encrypt.
     * @param iv - AES initialization vector.
     * @param key - Key to encrypt with.
     * @returns Encrypted data.
     */
    async encryptBufferCBC(data, iv, key) {
        const rawLength = data.length;
        const numPaddingBytes = 16 - (rawLength % 16);
        const paddingBuffer = Buffer.alloc(numPaddingBytes);
        // input num bytes needs to be a multiple of 16 and at least 1 byte
        // node uses PKCS#7-Padding scheme, where padding byte value = the number of padding bytes
        paddingBuffer.fill(numPaddingBytes);
        const input = Buffer.concat([data, paddingBuffer]);
        const api = await BarretenbergSyncTest.initSingleton();
        return Buffer.from(await api.aesEncryptBufferCbc(input, iv, key, input.length));
    }
    /**
     * Decrypt a buffer using AES-128-CBC.
     * We keep the padding in the returned buffer.
     * @param data - Data to decrypt.
     * @param iv - AES initialization vector.
     * @param key - Key to decrypt with.
     * @returns Decrypted data.
     */
    async decryptBufferCBCKeepPadding(data, iv, key) {
        const api = await BarretenbergSyncTest.initSingleton();
        return Buffer.from(await api.aesDecryptBufferCbc(data, iv, key, data.length));
    }
    /**
     * Decrypt a buffer using AES-128-CBC.
     * @param data - Data to decrypt.
     * @param iv - AES initialization vector.
     * @param key - Key to decrypt with.
     * @returns Decrypted data.
     */
    async decryptBufferCBC(data, iv, key) {
        const paddedBuffer = await this.decryptBufferCBCKeepPadding(data, iv, key);
        const paddingToRemove = paddedBuffer[paddedBuffer.length - 1];
        return paddedBuffer.subarray(0, paddedBuffer.length - paddingToRemove);
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi9zcmMvY3J5cHRvL2FlczEyOC9pbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsTUFBTSxFQUFFLE1BQU0sUUFBUSxDQUFDO0FBQ2hDLE9BQU8sRUFBRSxvQkFBb0IsRUFBRSxNQUFNLFVBQVUsQ0FBQztBQUVoRDs7R0FFRztBQUNILE1BQU0sT0FBTyxNQUFNO0lBQ2pCOzs7Ozs7T0FNRztJQUNJLEtBQUssQ0FBQyxnQkFBZ0IsQ0FBQyxJQUFnQixFQUFFLEVBQWMsRUFBRSxHQUFlO1FBQzdFLE1BQU0sU0FBUyxHQUFHLElBQUksQ0FBQyxNQUFNLENBQUM7UUFDOUIsTUFBTSxlQUFlLEdBQUcsRUFBRSxHQUFHLENBQUMsU0FBUyxHQUFHLEVBQUUsQ0FBQyxDQUFDO1FBQzlDLE1BQU0sYUFBYSxHQUFHLE1BQU0sQ0FBQyxLQUFLLENBQUMsZUFBZSxDQUFDLENBQUM7UUFDcEQsbUVBQW1FO1FBQ25FLDBGQUEwRjtRQUMxRixhQUFhLENBQUMsSUFBSSxDQUFDLGVBQWUsQ0FBQyxDQUFDO1FBQ3BDLE1BQU0sS0FBSyxHQUFHLE1BQU0sQ0FBQyxNQUFNLENBQUMsQ0FBQyxJQUFJLEVBQUUsYUFBYSxDQUFDLENBQUMsQ0FBQztRQUVuRCxNQUFNLEdBQUcsR0FBRyxNQUFNLG9CQUFvQixDQUFDLGFBQWEsRUFBRSxDQUFDO1FBQ3ZELE9BQU8sTUFBTSxDQUFDLElBQUksQ0FBQyxNQUFNLEdBQUcsQ0FBQyxtQkFBbUIsQ0FBQyxLQUFLLEVBQUUsRUFBRSxFQUFFLEdBQUcsRUFBRSxLQUFLLENBQUMsTUFBTSxDQUFDLENBQUMsQ0FBQztJQUNsRixDQUFDO0lBRUQ7Ozs7Ozs7T0FPRztJQUNJLEtBQUssQ0FBQywyQkFBMkIsQ0FBQyxJQUFnQixFQUFFLEVBQWMsRUFBRSxHQUFlO1FBQ3hGLE1BQU0sR0FBRyxHQUFHLE1BQU0sb0JBQW9CLENBQUMsYUFBYSxFQUFFLENBQUM7UUFDdkQsT0FBTyxNQUFNLENBQUMsSUFBSSxDQUFDLE1BQU0sR0FBRyxDQUFDLG1CQUFtQixDQUFDLElBQUksRUFBRSxFQUFFLEVBQUUsR0FBRyxFQUFFLElBQUksQ0FBQyxNQUFNLENBQUMsQ0FBQyxDQUFDO0lBQ2hGLENBQUM7SUFFRDs7Ozs7O09BTUc7SUFDSSxLQUFLLENBQUMsZ0JBQWdCLENBQUMsSUFBZ0IsRUFBRSxFQUFjLEVBQUUsR0FBZTtRQUM3RSxNQUFNLFlBQVksR0FBRyxNQUFNLElBQUksQ0FBQywyQkFBMkIsQ0FBQyxJQUFJLEVBQUUsRUFBRSxFQUFFLEdBQUcsQ0FBQyxDQUFDO1FBQzNFLE1BQU0sZUFBZSxHQUFHLFlBQVksQ0FBQyxZQUFZLENBQUMsTUFBTSxHQUFHLENBQUMsQ0FBQyxDQUFDO1FBQzlELE9BQU8sWUFBWSxDQUFDLFFBQVEsQ0FBQyxDQUFDLEVBQUUsWUFBWSxDQUFDLE1BQU0sR0FBRyxlQUFlLENBQUMsQ0FBQztJQUN6RSxDQUFDO0NBQ0YifQ==