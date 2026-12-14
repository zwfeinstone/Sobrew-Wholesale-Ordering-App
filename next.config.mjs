/** @type {import('next').NextConfig} */
const nextConfig = {
  // Recovery links can contain single-use credentials, including legacy links.
  logging: {
    incomingRequests: { ignore: [/^\/(?:auth\/recovery|reset-password)\/?\?/i] },
  },
  async rewrites() {
    // Consume the URL in the callback before React can serialize searchParams.
    return {
      beforeFiles: ['token_hash', 'code'].map((key) => ({
        source: '/reset-password',
        has: [{ type: 'query', key, value: '[\\s\\S]*' }],
        destination: '/auth/recovery',
      })),
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return ['/forgot-password', '/reset-password', '/auth/recovery'].map((source) => ({
      source,
      headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    }));
  },
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
    },
  },
  images: {
    minimumCacheTTL: 60 * 60 * 24 * 30,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'ovrzooxvvernqqcotpkv.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  }
};
export default nextConfig;
