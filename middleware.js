/**
 * Vercel Edge Middleware runs before the serverless function.
 * Return static "first paint" HTML for embedded GET /admin so the iframe is never blank.
 * (Otherwise the app's loaders run first and return 302 to /auth/session-token before entry.server can respond.)
 */
export default function middleware(request) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/admin") {
    return;
  }
  const shop = url.searchParams.get("shop");
  if (!shop) {
    return;
  }
  if (url.searchParams.has("_app")) {
    return;
  }
  const qs = url.searchParams.toString();
  const nextUrl = `${url.pathname}${qs ? "?" + qs + "&" : "?"}_app=1`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=${encodeURI(nextUrl)}"><title>VIN Decoder</title><style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;color:#202223;} .m{font-size:1rem;}</style></head><body><p class="m"><strong>VIN Decoder</strong> – loading…</p><script>try{window.location.replace(${JSON.stringify(nextUrl)});}catch(e){}</script></body></html>`;
  const csp = `frame-ancestors https://${shop} https://admin.shopify.com https://*.myshopify.com https://*.spin.dev https://admin.shop.dev;`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "Cache-Control": "no-store",
    },
  });
}
