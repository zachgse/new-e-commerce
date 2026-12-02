import type { NextConfig } from "next";
import { readS3Config } from "./lib/storage/config";

// Uploaded product images in the S3 bucket (e.g. Supabase) are served from its
// public URL; next/image only optimizes remote images matching remotePatterns.
const s3 = readS3Config();

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  images: s3 ? { remotePatterns: [new URL(`${s3.publicUrl}/products/**`)] } : undefined,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
