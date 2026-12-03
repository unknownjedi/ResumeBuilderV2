import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "better-sqlite3",
    "playwright",
    "pdfjs-dist",
    "@huggingface/transformers",
  ],
  poweredByHeader: false,
};

export default nextConfig;
