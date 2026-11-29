/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  turbopack: {
    root: import.meta.dirname,
  },
  async rewrites() {
    const apiUrl =
      process.env.GATEWAY_URL ||
      process.env.GATEWAY_API_URL ||
      (process.env.NODE_ENV === "production"
        ? "http://gateway:3000"
        : "http://127.0.0.1:3000");
    return [
      { source: "/api/:path*", destination: `${apiUrl}/api/:path*` },
      { source: "/v1/:path*", destination: `${apiUrl}/v1/:path*` },
      { source: "/openai/:path*", destination: `${apiUrl}/openai/:path*` },
      { source: "/metrics", destination: `${apiUrl}/metrics` },
    ];
  },
};

export default nextConfig;
