import { z } from "zod";
import { TAG_REGEX } from "./shared.js";
export const depositAddressParamsSchema = z.object({
    tag: z
        .string()
        .transform((v) => {
        let tag = v.trim().toLowerCase();
        if (tag.startsWith("@"))
            tag = tag.slice(1);
        if (tag.endsWith(".zk.money"))
            tag = tag.slice(0, -9);
        return tag;
    })
        .pipe(z
        .string()
        .min(3, "Tag must be at least 3 characters")
        .max(32, "Tag must be at most 32 characters")
        .regex(TAG_REGEX, "Tag must be alphanumeric with hyphens, no leading/trailing hyphens")),
});
//# sourceMappingURL=depositAddressSchema.js.map