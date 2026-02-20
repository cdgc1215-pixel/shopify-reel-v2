import { LRUCache } from 'lru-cache';
import { fetchJsonWithPolicy } from "./http.server.js";

// Cache configuration
const vinCache = new LRUCache({
  max: 1000, // Cache 1000 most recent VINs
  ttl: 1000 * 60 * 60 * 24, // 24 hour TTL
  allowStale: false,
  updateAgeOnGet: true,
});

const NHTSA_BASE = "https://vpic.nhtsa.dot.gov/api";

/**
 * Decode a VIN using NHTSA VPIC API. Returns { decoded, raw } or throws.
 * @param {string} vin - 8–17 character VIN
 * @returns {Promise<{ decoded: object, raw: object }>}
 */
export async function decodeVin(vin) {
  const v = String(vin).trim().toUpperCase();
  if (!v || v.length < 8) {
    throw new Error("Please provide a valid VIN (8–17 characters).");
  }

  // Check cache first
  const cached = vinCache.get(v);
  if (cached) {
    console.log('[VIN Cache] Cache hit for VIN:', v);
    return cached;
  }

    console.log('[VIN Cache] Cache miss for VIN:', v);
  
  const api = await fetchJsonWithPolicy(
    `${NHTSA_BASE}/vehicles/DecodeVinValues/${encodeURIComponent(v)}?format=json`,
    { headers: { Accept: "application/json" }, timeoutMs: 10_000, retries: 2 }
  );
  if (!api.ok) throw new Error("NHTSA API unavailable");

  const data = api.data;
  if (!data?.Results?.[0]) throw new Error("No decode results for this VIN.");

  const raw = data.Results[0];
  const decoded = {
    vin: raw.VIN,
    year: raw.ModelYear || null,
    make: raw.Make || null,
    manufacturer: raw.Manufacturer || null,
    model: raw.Model || null,
    series: raw.Series || null,
    trim: raw.Trim || raw.Trim2 || null,
    bodyClass: raw.BodyClass || null,
    vehicleType: raw.VehicleType || null,
    engineCylinders: raw.EngineCylinders || null,
    displacementL: raw.DisplacementL || null,
    fuelTypePrimary: raw.FuelTypePrimary || null,
    driveType: raw.DriveType || null,
    transmissionStyle: raw.TransmissionStyle || null,
    plantCity: raw.PlantCity || null,
    plantState: raw.PlantState || null,
    plantCountry: raw.PlantCountry || null,
    errorCode: raw.ErrorCode || null,
    errorText: raw.ErrorText || null,
  };

  const result = { decoded, raw };
  vinCache.set(v, result);
  return result;
}

/** Build vehicle title from decoded data */
export function vehicleTitleFromDecoded(decoded) {
  return (
    [decoded.year, decoded.make, decoded.model, decoded.trim]
      .filter(Boolean)
      .join(" ")
      .trim() || decoded.vehicleType || "Vehicle"
  );
}

/** Escape HTML for safe use in product description */
function escapeHtml(s) {
  if (s == null || typeof s !== "string") return "";
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Map bodyClass/vehicleType to short vehicle type (Sedan, SUV, Truck, Van, etc.) */
function shortVehicleType(bodyClass, vehicleType) {
  const raw = `${bodyClass || ""} ${vehicleType || ""}`.toLowerCase();
  if (raw.includes("suv") || raw.includes("sport utility") || raw.includes("multipurpose") || raw.includes("mpv")) return "SUV";
  if (raw.includes("truck") || raw.includes("pickup")) return "Truck";
  if (raw.includes("van")) return "Van";
  if (raw.includes("coupe")) return "Coupe";
  if (raw.includes("sedan") || raw.includes("saloon") || raw.includes("passenger car")) return "Sedan";
  if (raw.includes("hatchback")) return "Hatchback";
  if (raw.includes("convertible")) return "Convertible";
  if (raw.includes("wagon")) return "Wagon";
  return "";
}

/** Build HTML description from decoded data (Speedy Motor Group template) */
export function vehicleDescriptionFromDecoded(decoded, vin) {
  const v = (vin || decoded?.vin || "").trim().toUpperCase();
  const d = decoded || {};
  const y = escapeHtml(String(d.year || "").trim());
  const make = escapeHtml(String(d.make || "").trim());
  const model = escapeHtml(String(d.model || "").trim());
  const trim = escapeHtml(String(d.trim || "").trim());
  const driveType = escapeHtml(String(d.driveType || "").trim());
  const vinEsc = escapeHtml(v);
  const vehicleTypeShort = shortVehicleType(d.bodyClass, d.vehicleType);

  const line1Parts = [y, make, model].filter(Boolean).join(" ");
  const dashParts = [trim, vehicleTypeShort].filter(Boolean).join(" ");
  const line1 = [line1Parts, dashParts, driveType, vinEsc].filter(Boolean).join(" - ");

  const parts = [];
  if (line1) parts.push(`<p>${line1}</p>`);
  parts.push(
    "<p>This vehicle is being sold - As Is, Cash Only, Salvage Title, Airbags Deployed</p>"
  );
  parts.push("<p>Call, Text or WhatsApp available 24/7 - 7865782276</p>");
  parts.push(
    "<p>Speedy Motor Group - We are the leader in Damaged &amp; Repairable Vehicles in the USA - We offer Shipping National &amp; Worldwide!</p>"
  );
  parts.push("<p>7103 NW 61st ST, Miami, FL 33166</p>");
  parts.push("<p>📞 7️⃣8️⃣6️⃣5️⃣7️⃣8️⃣2️⃣2️⃣7️⃣6️⃣</p>");
  return parts.join("\n");
}

/** Build product type from decoded (body style / vehicle type) */
export function productTypeFromDecoded(decoded) {
  const d = decoded || {};
  return d.bodyClass || d.vehicleType || "Vehicle";
}

/** Build tags array from decoded data for search/collections */
export function tagsFromDecoded(decoded) {
  const d = decoded || {};
  const tags = [];
  if (d.year) tags.push(String(d.year));
  if (d.make) tags.push(d.make);
  if (d.model) tags.push(d.model);
  if (d.trim) tags.push(d.trim);
  if (d.fuelTypePrimary) tags.push(d.fuelTypePrimary);
  if (d.driveType) tags.push(d.driveType);
  if (d.bodyClass) tags.push(d.bodyClass);
  if (d.vehicleType) tags.push(d.vehicleType);
  return [...new Set(tags)].filter(Boolean).slice(0, 20);
}
