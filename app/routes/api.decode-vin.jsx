import { authenticate } from "../shopify.server";
import { decodeVin } from "../vin-decode.server.js";
import { logServerError } from "../http.server.js";
import { enforceRateLimit, isValidVin, normalizeVin } from "../security.server.js";

/** @type {import("react-router").LoaderFunctionArgs} */
export async function loader({ request }) {
  const { session } = await authenticate.admin(request);
  const limited = enforceRateLimit(request, {
    scope: "api.decode-vin",
    limit: 30,
    windowMs: 60_000,
    keyParts: [session?.shop || "unknown"],
  });
  if (!limited.ok) {
    return Response.json(
      { error: "Too many VIN decode requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }
    );
  }
  const url = new URL(request.url);
  const vin = normalizeVin(url.searchParams.get("vin"));
  if (!isValidVin(vin)) {
    return Response.json(
      { error: "Please provide a valid VIN (8–17 characters)." },
      { status: 400 }
    );
  }
  try {
    const { decoded, raw } = await decodeVin(vin);
    return Response.json({ decoded, raw });
  } catch (err) {
    logServerError("api.decode-vin", err, { shop: session?.shop, vin });
    const status = err?.message?.includes("No decode results") ? 404 : 502;
    return Response.json(
      { error: status === 404 ? "No decode results found for this VIN." : "Failed to decode VIN." },
      { status }
    );
  }
}

// Resource route: no UI
export default function ApiDecodeVin() {
  return null;
}
