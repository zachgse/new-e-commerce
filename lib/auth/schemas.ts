import { z } from "zod";

export const adminLoginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Email is required")
    .max(255)
    .pipe(z.email("Enter a valid email address")),
  password: z.string().min(1, "Password is required").max(128),
});
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;
