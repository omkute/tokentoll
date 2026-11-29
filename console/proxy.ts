import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export default function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/v1/") ||
    pathname.startsWith("/openai/") ||
    pathname === "/metrics"
  ) {
    const gatewayUrl =
      process.env.GATEWAY_URL ||
      process.env.GATEWAY_API_URL ||
      "http://127.0.0.1:3000";
    const targetUrl = new URL(pathname + search, gatewayUrl);
    return NextResponse.rewrite(targetUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*", "/v1/:path*", "/openai/:path*", "/metrics"],
};
