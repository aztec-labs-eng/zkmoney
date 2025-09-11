import { z } from 'zod';
import { Buffer32 } from '../buffer/buffer32.js';
import { SecretValue } from '../config/secret_value.js';
import { EthAddress } from '../eth-address/index.js';
import { Fq, Fr } from '../fields/fields.js';
import { Point } from '../fields/point.js';
import { isHex, withoutHexPrefix } from '../string/index.js';
import { bufferSchema, hexSchema } from './utils.js';
export const schemas = {
    /** Accepts a hex string. */
    EthAddress: EthAddress.schema,
    /** Accepts a hex string. */
    Fr: Fr.schema,
    /** Accepts a hex string. */
    Fq: Fq.schema,
    /** Point. Serialized as a hex string. */
    Point: Point.schema,
    /** Coerces any input to bigint. */
    BigInt: z.union([z.bigint(), z.number(), z.string()]).pipe(z.coerce.bigint()),
    /** Coerces any input to integer number. */
    Integer: z.union([z.bigint(), z.number(), z.string()]).pipe(z.coerce.number().int()),
    /** Coerces input to UInt32. */
    UInt32: z.union([z.bigint(), z.number(), z.string()]).pipe(z.coerce
        .number()
        .int()
        .min(0)
        .max(2 ** 32 - 1)),
    /** Accepts a hex string as a Buffer32 type. */
    Buffer32: z.string().refine(isHex, 'Not a valid hex string').transform(Buffer32.fromString),
    /** Accepts a base64 string or an object `{ type: 'Buffer', data: [byte, byte...] }` as a buffer. */
    Buffer: z.union([
        bufferSchema,
        z
            .object({
            type: z.literal('Buffer'),
            data: z.array(z.number().int().min(0).max(255)),
        })
            .transform(({ data }) => Buffer.from(data)),
    ]),
    /** Accepts a hex string as a buffer. */
    BufferHex: z
        .string()
        .refine(isHex, 'Not a valid hex string')
        .transform(withoutHexPrefix)
        .transform(data => Buffer.from(data, 'hex')),
    /** Hex string with an optional 0x prefix which gets removed as part of the parsing. */
    HexString: hexSchema,
    /** A secret config value */
    SecretValue: SecretValue.schema,
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic2NoZW1hcy5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbIi4uLy4uL3NyYy9zY2hlbWFzL3NjaGVtYXMudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLENBQUMsRUFBRSxNQUFNLEtBQUssQ0FBQztBQUV4QixPQUFPLEVBQUUsUUFBUSxFQUFFLE1BQU0sdUJBQXVCLENBQUM7QUFDakQsT0FBTyxFQUFFLFdBQVcsRUFBRSxNQUFNLDJCQUEyQixDQUFDO0FBQ3hELE9BQU8sRUFBRSxVQUFVLEVBQUUsTUFBTSx5QkFBeUIsQ0FBQztBQUNyRCxPQUFPLEVBQUUsRUFBRSxFQUFFLEVBQUUsRUFBRSxNQUFNLHFCQUFxQixDQUFDO0FBQzdDLE9BQU8sRUFBRSxLQUFLLEVBQUUsTUFBTSxvQkFBb0IsQ0FBQztBQUMzQyxPQUFPLEVBQUUsS0FBSyxFQUFFLGdCQUFnQixFQUFFLE1BQU0sb0JBQW9CLENBQUM7QUFDN0QsT0FBTyxFQUFFLFlBQVksRUFBRSxTQUFTLEVBQUUsTUFBTSxZQUFZLENBQUM7QUFFckQsTUFBTSxDQUFDLE1BQU0sT0FBTyxHQUFHO0lBQ3JCLDRCQUE0QjtJQUM1QixVQUFVLEVBQUUsVUFBVSxDQUFDLE1BQU07SUFFN0IsNEJBQTRCO0lBQzVCLEVBQUUsRUFBRSxFQUFFLENBQUMsTUFBTTtJQUViLDRCQUE0QjtJQUM1QixFQUFFLEVBQUUsRUFBRSxDQUFDLE1BQU07SUFFYix5Q0FBeUM7SUFDekMsS0FBSyxFQUFFLEtBQUssQ0FBQyxNQUFNO0lBRW5CLG1DQUFtQztJQUNuQyxNQUFNLEVBQUUsQ0FBQyxDQUFDLEtBQUssQ0FBQyxDQUFDLENBQUMsQ0FBQyxNQUFNLEVBQUUsRUFBRSxDQUFDLENBQUMsTUFBTSxFQUFFLEVBQUUsQ0FBQyxDQUFDLE1BQU0sRUFBRSxDQUFDLENBQUMsQ0FBQyxJQUFJLENBQUMsQ0FBQyxDQUFDLE1BQU0sQ0FBQyxNQUFNLEVBQUUsQ0FBQztJQUU3RSwyQ0FBMkM7SUFDM0MsT0FBTyxFQUFFLENBQUMsQ0FBQyxLQUFLLENBQUMsQ0FBQyxDQUFDLENBQUMsTUFBTSxFQUFFLEVBQUUsQ0FBQyxDQUFDLE1BQU0sRUFBRSxFQUFFLENBQUMsQ0FBQyxNQUFNLEVBQUUsQ0FBQyxDQUFDLENBQUMsSUFBSSxDQUFDLENBQUMsQ0FBQyxNQUFNLENBQUMsTUFBTSxFQUFFLENBQUMsR0FBRyxFQUFFLENBQUM7SUFFcEYsK0JBQStCO0lBQy9CLE1BQU0sRUFBRSxDQUFDLENBQUMsS0FBSyxDQUFDLENBQUMsQ0FBQyxDQUFDLE1BQU0sRUFBRSxFQUFFLENBQUMsQ0FBQyxNQUFNLEVBQUUsRUFBRSxDQUFDLENBQUMsTUFBTSxFQUFFLENBQUMsQ0FBQyxDQUFDLElBQUksQ0FDeEQsQ0FBQyxDQUFDLE1BQU07U0FDTCxNQUFNLEVBQUU7U0FDUixHQUFHLEVBQUU7U0FDTCxHQUFHLENBQUMsQ0FBQyxDQUFDO1NBQ04sR0FBRyxDQUFDLENBQUMsSUFBSSxFQUFFLEdBQUcsQ0FBQyxDQUFDLENBQ3BCO0lBRUQsK0NBQStDO0lBQy9DLFFBQVEsRUFBRSxDQUFDLENBQUMsTUFBTSxFQUFFLENBQUMsTUFBTSxDQUFDLEtBQUssRUFBRSx3QkFBd0IsQ0FBQyxDQUFDLFNBQVMsQ0FBQyxRQUFRLENBQUMsVUFBVSxDQUFDO0lBRTNGLG9HQUFvRztJQUNwRyxNQUFNLEVBQUUsQ0FBQyxDQUFDLEtBQUssQ0FBQztRQUNkLFlBQVk7UUFDWixDQUFDO2FBQ0UsTUFBTSxDQUFDO1lBQ04sSUFBSSxFQUFFLENBQUMsQ0FBQyxPQUFPLENBQUMsUUFBUSxDQUFDO1lBQ3pCLElBQUksRUFBRSxDQUFDLENBQUMsS0FBSyxDQUFDLENBQUMsQ0FBQyxNQUFNLEVBQUUsQ0FBQyxHQUFHLEVBQUUsQ0FBQyxHQUFHLENBQUMsQ0FBQyxDQUFDLENBQUMsR0FBRyxDQUFDLEdBQUcsQ0FBQyxDQUFDO1NBQ2hELENBQUM7YUFDRCxTQUFTLENBQUMsQ0FBQyxFQUFFLElBQUksRUFBRSxFQUFFLEVBQUUsQ0FBQyxNQUFNLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQyxDQUFDO0tBQzlDLENBQUM7SUFFRix3Q0FBd0M7SUFDeEMsU0FBUyxFQUFFLENBQUM7U0FDVCxNQUFNLEVBQUU7U0FDUixNQUFNLENBQUMsS0FBSyxFQUFFLHdCQUF3QixDQUFDO1NBQ3ZDLFNBQVMsQ0FBQyxnQkFBZ0IsQ0FBQztTQUMzQixTQUFTLENBQUMsSUFBSSxDQUFDLEVBQUUsQ0FBQyxNQUFNLENBQUMsSUFBSSxDQUFDLElBQUksRUFBRSxLQUFLLENBQUMsQ0FBQztJQUU5Qyx1RkFBdUY7SUFDdkYsU0FBUyxFQUFFLFNBQVM7SUFFcEIsNEJBQTRCO0lBQzVCLFdBQVcsRUFBRSxXQUFXLENBQUMsTUFBTTtDQUNoQyxDQUFDIn0=