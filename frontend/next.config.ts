import type { NextConfig } from 'next';

const isStandalone = process.env.VOXMIND_NEXT_OUTPUT === 'standalone';

const nextConfig: NextConfig = {
  // Static export (`out/`) powers Electron's zero-Node in-process static server
  // (A7) and future Tauri v2 builds; pass VOXMIND_NEXT_OUTPUT=standalone if
  // building a containerised Node server image.
  output: isStandalone ? 'standalone' : 'export',
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
