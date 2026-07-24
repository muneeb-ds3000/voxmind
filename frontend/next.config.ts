import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Standalone output bundles only the files the server needs, so the Docker
  // runtime stage stays small (§13.6). Requires copying .next/standalone plus
  // .next/static and public/ — see the Dockerfile.
  output: 'standalone',
};

export default nextConfig;
