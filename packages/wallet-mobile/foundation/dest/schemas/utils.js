import { OK, ZodFirstPartyTypeKind, ZodOptional, ZodParsedType, z, } from 'zod';
import { pick } from '../collection/object.js';
import { isHex, withoutHexPrefix } from '../string/index.js';
export const hexSchema = z.string().refine(isHex, 'Not a valid hex string').transform(withoutHexPrefix);
// Copied from zod internals, which was copied from https://stackoverflow.com/questions/7860392/determine-if-string-is-in-base64-using-javascript
const base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
/** Schema for a buffer represented as a base64 string. */
export const bufferSchema = z
    .string()
    // We only test the str for base64 if it's shorter than 1024 bytes, otherwise we've run into maximum
    // stack size exceeded errors when trying to validate excessively long strings (such as contract bytecode).
    .refine(str => str.length > 1024 || base64Regex.test(str), 'Not a valid base64 string')
    .transform(data => Buffer.from(data, 'base64'));
export class ZodNullableOptional extends ZodOptional {
    _isNullableOptional = true;
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType === ZodParsedType.undefined || parsedType === ZodParsedType.null) {
            return OK(undefined);
        }
        return this._def.innerType._parse(input);
    }
    static create(type) {
        return new ZodNullableOptional({
            innerType: type,
            typeName: ZodFirstPartyTypeKind.ZodOptional,
        });
    }
}
/**
 * Declares a parameter as optional. Use this over z.optional in order to accept nulls as undefineds.
 * This is required as JSON does not have an undefined type, and null is used to represent it, so we
 * need to convert nulls to undefineds as we parse.
 */
export function optional(schema) {
    return ZodNullableOptional.create(schema);
}
/**
 * Creates a schema that accepts a hex string and uses it to hydrate an instance.
 * @param klazz - Class that implements either fromString or fromBuffer.
 * @returns A schema for the class.
 */
export function hexSchemaFor(klazz, refinement) {
    const stringSchema = refinement ? z.string().refine(refinement, `Not a valid instance`) : z.string();
    const hexSchema = stringSchema.refine(isHex, 'Not a valid hex string');
    return 'fromString' in klazz
        ? hexSchema.transform(klazz.fromString.bind(klazz))
        : hexSchema.transform(str => Buffer.from(withoutHexPrefix(str), 'hex')).transform(klazz.fromBuffer.bind(klazz));
}
/**
 * Creates a schema that accepts a base64 string and uses it to hydrate an instance.
 * @param klazz - Class that implements fromBuffer.
 * @returns A schema for the class.
 */
export function bufferSchemaFor(klazz) {
    return bufferSchema.transform(klazz.fromBuffer.bind(klazz));
}
/** Creates a schema for a js Map type that matches the serialization used in jsonStringify. */
export function mapSchema(key, value) {
    return z.array(z.tuple([key, value])).transform(entries => new Map(entries));
}
/** Creates a schema for a js Set type that matches the serialization used in jsonStringify. */
export function setSchema(value) {
    return z.array(value).transform(entries => new Set(entries));
}
/** Given an already parsed and validated object, extracts the keys defined in the given schema. Does not validate again. */
export function pickFromSchema(obj, schema) {
    return pick(obj, ...Object.keys(schema.shape));
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidXRpbHMuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi9zcmMvc2NoZW1hcy91dGlscy50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQ0wsRUFBRSxFQUdGLHFCQUFxQixFQUVyQixXQUFXLEVBQ1gsYUFBYSxFQUliLENBQUMsR0FDRixNQUFNLEtBQUssQ0FBQztBQUViLE9BQU8sRUFBRSxJQUFJLEVBQUUsTUFBTSx5QkFBeUIsQ0FBQztBQUMvQyxPQUFPLEVBQUUsS0FBSyxFQUFFLGdCQUFnQixFQUFFLE1BQU0sb0JBQW9CLENBQUM7QUFHN0QsTUFBTSxDQUFDLE1BQU0sU0FBUyxHQUFHLENBQUMsQ0FBQyxNQUFNLEVBQUUsQ0FBQyxNQUFNLENBQUMsS0FBSyxFQUFFLHdCQUF3QixDQUFDLENBQUMsU0FBUyxDQUFDLGdCQUFnQixDQUFDLENBQUM7QUFFeEcsaUpBQWlKO0FBQ2pKLE1BQU0sV0FBVyxHQUFHLGtFQUFrRSxDQUFDO0FBRXZGLDBEQUEwRDtBQUMxRCxNQUFNLENBQUMsTUFBTSxZQUFZLEdBQUcsQ0FBQztLQUMxQixNQUFNLEVBQUU7SUFDVCxvR0FBb0c7SUFDcEcsMkdBQTJHO0tBQzFHLE1BQU0sQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFDLEdBQUcsQ0FBQyxNQUFNLEdBQUcsSUFBSSxJQUFJLFdBQVcsQ0FBQyxJQUFJLENBQUMsR0FBRyxDQUFDLEVBQUUsMkJBQTJCLENBQUM7S0FDdEYsU0FBUyxDQUFDLElBQUksQ0FBQyxFQUFFLENBQUMsTUFBTSxDQUFDLElBQUksQ0FBQyxJQUFJLEVBQUUsUUFBUSxDQUFDLENBQUMsQ0FBQztBQUVsRCxNQUFNLE9BQU8sbUJBQTBDLFNBQVEsV0FBYztJQUMzRSxtQkFBbUIsR0FBRyxJQUFJLENBQUM7SUFFbEIsTUFBTSxDQUFDLEtBQWlCO1FBQy9CLE1BQU0sVUFBVSxHQUFHLElBQUksQ0FBQyxRQUFRLENBQUMsS0FBSyxDQUFDLENBQUM7UUFDeEMsSUFBSSxVQUFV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