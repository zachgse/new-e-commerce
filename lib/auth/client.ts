"use client";

import { anonymousClient, inferAdditionalFields } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  plugins: [
    anonymousClient(),
    // Mirrors user.additionalFields in lib/auth/server.ts (role/status are
    // deliberately absent: they are server-controlled).
    inferAdditionalFields({
      user: {
        firstName: { type: "string", required: false },
        lastName: { type: "string", required: false },
        phone: { type: "string", required: false },
      },
    }),
  ],
});
