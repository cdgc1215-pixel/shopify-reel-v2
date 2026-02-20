import { useEffect, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { logServerError } from "../http.server.js";
import {
  decodeVin,
  vehicleDescriptionFromDecoded,
  vehicleTitleFromDecoded,
  tagsFromDecoded,
} from "../vin-decode.server.js";
import {
  enforceRateLimit,
  isValidVin,
  normalizeVin,
} from "../security.server.js";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  return { shop: session?.shop ?? "" };
};

export const action = async ({ request }) => {
  if (request.method !== "POST") return null;
  const { admin, session } = await authenticate.admin(request);
  const limited = enforceRateLimit(request, {
    scope: "admin.create-draft",
    limit: 20,
    windowMs: 60_000,
    keyParts: [session?.shop || "unknown"],
  });
  if (!limited.ok) {
    return Response.json(
      { error: "Too many requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }
    );
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400 });
  }
  const { title: lineTitle, vin, decodeAndCreateDraft } = body || {};
  const normalizedVin = normalizeVin(vin);
  if (normalizedVin && !isValidVin(normalizedVin)) {
    return Response.json({ error: "Please provide a valid VIN (8-17 characters)." }, { status: 400 });
  }
  let titleForDraft = lineTitle;
  let decodedForResponse = null;
  let vinForNote = normalizedVin || "";

  if (decodeAndCreateDraft && vinForNote) {
    const decodeLimited = enforceRateLimit(request, {
      scope: "admin.decode-and-create",
      limit: 10,
      windowMs: 60_000,
      keyParts: [session?.shop || "unknown"],
    });
    if (!decodeLimited.ok) {
      return Response.json(
        { error: "Too many decode requests. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(decodeLimited.retryAfterSeconds) } }
      );
    }
    try {
      const { decoded } = await decodeVin(vinForNote);
      decodedForResponse = decoded;
      titleForDraft = vehicleTitleFromDecoded(decoded);
      vinForNote = decoded.vin || vinForNote;
    } catch (err) {
      logServerError("admin._index.decodeVin", err, { shop: session?.shop });
      return Response.json(
        { error: "Failed to decode VIN." },
        { status: 502 }
      );
    }
  } else if (!titleForDraft || typeof titleForDraft !== "string") {
    return Response.json({ error: "Missing vehicle title or VIN for decode" }, { status: 400 });
  }

  const safeTitle = String(titleForDraft || "").trim();
  if (!safeTitle) {
    return Response.json({ error: "Missing vehicle title or VIN for decode" }, { status: 400 });
  }
  const productInput = {
    title: safeTitle.slice(0, 255),
    status: "DRAFT",
    productType: "Vehicles",
  };
  try {
    const taxonomyRes = await admin.graphql(
      `#graphql
      query getVehiclesCategory {
        taxonomy {
          categories(first: 30, search: "Vehicles") {
            nodes {
              id
              name
              fullName
            }
          }
        }
      }`
    );
    const taxonomyJson = await taxonomyRes.json();
    const nodes = taxonomyJson?.data?.taxonomy?.categories?.nodes ?? [];
    const vehiclesCategory = nodes.find(
      (n) => n?.name === "Vehicles" || n?.fullName === "Vehicles"
    );
    if (vehiclesCategory?.id) productInput.category = vehiclesCategory.id;
  } catch {
    /* ignore; category is optional */
  }
  if (decodedForResponse) {
    const desc = vehicleDescriptionFromDecoded(decodedForResponse, vinForNote);
    if (desc) productInput.descriptionHtml = desc;
    const tags = tagsFromDecoded(decodedForResponse);
    if (tags.length) productInput.tags = tags;
    if (decodedForResponse.manufacturer) productInput.vendor = decodedForResponse.manufacturer;
  }
  let productId = null;
  try {
    const productRes = await admin.graphql(
      `#graphql
      mutation productCreate($product: ProductCreateInput!) {
        productCreate(product: $product) {
          product { id title status }
          userErrors { field message }
        }
      }`,
      { variables: { product: productInput } }
    );
    const productJson = await productRes.json();
    const productPayload = productJson?.data?.productCreate;
    const productErrs = productPayload?.userErrors || [];
    if (productErrs.length) {
      logServerError("admin._index.productCreate.userErrors", new Error("Shopify userErrors"), {
        shop: session?.shop,
        userErrors: productErrs,
      });
      return Response.json({ error: "Could not create draft product." }, { status: 400 });
    }
    const product = productPayload?.product;
    if (!product?.id) {
      return Response.json({ error: "Could not create draft product." }, { status: 500 });
    }
    productId = product.id;
  } catch (err) {
    logServerError("admin._index.productCreate", err, { shop: session?.shop });
    return Response.json({ error: "Could not create draft product." }, { status: 502 });
  }
  const metafieldsPayload = [
    { namespace: "vin_decoder", key: "vin", type: "single_line_text_field", value: vinForNote },
    { namespace: "vin_decoder", key: "decoded", type: "json", value: JSON.stringify({ ...(decodedForResponse || {}), vin: vinForNote }) },
    ...(decodedForResponse?.year != null ? [{ namespace: "vin_decoder", key: "year", type: "single_line_text_field", value: String(decodedForResponse.year) }] : []),
    ...(decodedForResponse?.make ? [{ namespace: "vin_decoder", key: "make", type: "single_line_text_field", value: decodedForResponse.make }] : []),
    ...(decodedForResponse?.model ? [{ namespace: "vin_decoder", key: "model", type: "single_line_text_field", value: decodedForResponse.model }] : []),
    ...(decodedForResponse?.driveType ? [{ namespace: "vin_decoder", key: "drivetrain", type: "single_line_text_field", value: decodedForResponse.driveType }] : []),
    ...(decodedForResponse?.fuelTypePrimary ? [{ namespace: "vin_decoder", key: "fuel_type", type: "single_line_text_field", value: decodedForResponse.fuelTypePrimary }] : []),
    ...(decodedForResponse?.transmissionStyle ? [{ namespace: "vin_decoder", key: "transmission", type: "single_line_text_field", value: decodedForResponse.transmissionStyle }] : []),
  ];
  if (metafieldsPayload.length > 0) {
    await admin.graphql(
      `#graphql
      mutation productUpdate($input: ProductInput!) {
        productUpdate(input: $input) {
          userErrors { field message }
        }
      }`,
      {
        variables: {
          input: {
            id: productId,
            metafields: metafieldsPayload,
          },
        },
      }
    );
  }
  let inventoryError = null;
  if (vinForNote && vinForNote.length >= 6) {
    const last6 = String(vinForNote).trim().toUpperCase().slice(-6);
    const variantRes = await admin.graphql(
      `#graphql
      query getFirstVariant($id: ID!) {
        product(id: $id) {
          variants(first: 1) {
            nodes { id inventoryItem { id } }
          }
        }
      }`,
      { variables: { id: productId } }
    );
    const variantJson = await variantRes.json();
    const variantNode = variantJson?.data?.product?.variants?.nodes?.[0];
    if (variantNode?.id) {
      await admin.graphql(
        `#graphql
        mutation productVariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            userErrors { field message }
          }
        }`,
        {
          variables: {
            productId,
            variants: [
              {
                id: variantNode.id,
                inventoryItem: { sku: last6, tracked: true },
              },
            ],
          },
        }
      );
      const invItemId = variantNode.inventoryItem?.id;
      if (invItemId) {
        await new Promise((r) => setTimeout(r, 800));
        let locationId = null;
        try {
          const locRes = await admin.graphql(
            `#graphql
            query getLocations {
              locations(first: 10) {
                nodes { id name }
              }
            }`
          );
          const locJson = await locRes.json();
          const nodes = locJson?.data?.locations?.nodes ?? [];
          const location = nodes.find((n) => /shop|main|primary|store/i.test(n?.name || '')) || nodes[0];
          locationId = location?.id;
        } catch {
          /* ignore */
        }
        if (locationId) {
          try {
            const activateRes = await admin.graphql(
              `#graphql
              mutation inventoryActivate($inventoryItemId: ID!, $locationId: ID!, $available: Int) {
                inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId, available: $available) {
                  inventoryLevel { id }
                  userErrors { message }
                }
              }`,
              {
                variables: {
                  inventoryItemId: invItemId,
                  locationId,
                  available: 1,
                },
              }
            );
            const activateJson = await activateRes.json();
            const activateErrs = activateJson?.data?.inventoryActivate?.userErrors ?? [];
            if (activateErrs.length > 0) {
              console.warn("[vin-decoder] inventoryActivate userErrors:", activateErrs);
            }
            const setQtyRes = await admin.graphql(
              `#graphql
              mutation inventorySetQuantities($input: InventorySetQuantitiesInput!) {
                inventorySetQuantities(input: $input) {
                  userErrors { code message }
                }
              }`,
              {
                variables: {
                  input: {
                    name: "available",
                    reason: "correction",
                    ignoreCompareQuantity: true,
                    quantities: [
                      { inventoryItemId: invItemId, locationId, quantity: 1 },
                    ],
                  },
                },
              }
            );
            const setQtyJson = await setQtyRes.json();
            const setQtyErrs = setQtyJson?.data?.inventorySetQuantities?.userErrors ?? [];
            if (setQtyErrs.length > 0) {
              inventoryError = setQtyErrs.map((e) => e.message || e.code).join("; ");
              console.warn("[vin-decoder] inventorySetQuantities userErrors:", setQtyErrs);
            }
          } catch (err) {
            inventoryError = err?.message || String(err);
            console.warn("[vin-decoder] inventory step failed:", err?.message || err);
          }
        } else {
          inventoryError = "Could not find a location for inventory.";
        }
      }
    }
  }
  if (decodeAndCreateDraft && decodedForResponse) {
    return Response.json({
      decoded: decodedForResponse,
      product: { id: productId },
      ...(inventoryError && { inventoryError }),
    });
  }
  return Response.json({
    product: { id: productId },
    ...(inventoryError && { inventoryError }),
  });
};

const VIN_LENGTH = 17;
const DECODE_API = "/api/decode-vin";

function DecodedResult({ data, onCreateDraft, onOpenDraft, draftFetcher }) {
  const d = data?.decoded;
  if (!d) return null;
  const title = [d.year, d.make, d.model, d.trim].filter(Boolean).join(" ");
  const rows = [
    ["Year", d.year],
    ["Make", d.make],
    ["Manufacturer", d.manufacturer],
    ["Model", d.model],
    ["Series", d.series],
    ["Trim", d.trim],
    ["Body class", d.bodyClass],
    ["Vehicle type", d.vehicleType],
    ["Engine cylinders", d.engineCylinders],
    ["Displacement (L)", d.displacementL],
    ["Fuel type", d.fuelTypePrimary],
    ["Drive type", d.driveType],
    ["Transmission", d.transmissionStyle],
    ["Plant", [d.plantCity, d.plantState, d.plantCountry].filter(Boolean).join(", ") || "—"],
  ].filter(([, v]) => v != null && v !== "");
  return (
    <s-section heading={title || "Decoded vehicle"}>
      <s-box
        padding="base"
        borderWidth="base"
        borderRadius="base"
        background="subdued"
      >
        <s-stack direction="block" gap="base">
          {rows.map(([label, value]) => (
            <s-stack key={label} direction="inline" gap="base">
              <s-text type="strong">{label}:</s-text>
              <s-text>{value}</s-text>
            </s-stack>
          ))}
        </s-stack>
      </s-box>
      {(d.errorCode || d.errorText) && (
        <s-banner tone="warning" slot="after">
          {d.errorText}
        </s-banner>
      )}
      {onCreateDraft && (
        <s-stack direction="inline" gap="base" slot="after">
          <s-button
            variant="primary"
            onClick={onCreateDraft}
            disabled={draftFetcher?.state === "submitting" || draftFetcher?.state === "loading"}
            {...(draftFetcher?.state === "submitting" ? { loading: true } : {})}
          >
            Create draft product
          </s-button>
          {onOpenDraft && draftFetcher?.data?.product?.id && (
            <s-button variant="secondary" onClick={onOpenDraft}>
              Open draft product
            </s-button>
          )}
        </s-stack>
      )}
    </s-section>
  );
}

function productAdminUrl(shop, productIdGid) {
  if (!shop || !productIdGid) return null;
  const numericId = productIdGid.replace(/^gid:\/\/shopify\/Product\//, "");
  if (!numericId) return null;
  return `https://admin.shopify.com/store/${shop.replace(".myshopify.com", "")}/products/${numericId}`;
}

export default function Index() {
  const { shop } = useLoaderData() ?? {};
  const [vin, setVin] = useState("");
  const [createdProducts, setCreatedProducts] = useState([]);
  const shopify = useAppBridge();
  const fetcher = useFetcher();
  const draftFetcher = useFetcher();
  const isLoading = fetcher.state === "loading";
  const result = fetcher.data;
  const error = result?.error;

  const handleDecode = () => {
    const v = vin.trim().toUpperCase();
    if (v.length < 8) return;
    fetcher.load(`${DECODE_API}?vin=${encodeURIComponent(v)}`);
  };

  const handleDecodeAndCreateDraft = () => {
    const v = vin.trim().toUpperCase();
    if (v.length < 8) return;
    draftFetcher.submit(
      { vin: v, decodeAndCreateDraft: true },
      { method: "POST", encType: "application/json" }
    );
  };

  const decodedData = result?.decoded
    ? result
    : draftFetcher.data?.decoded
      ? { decoded: draftFetcher.data.decoded }
      : null;

  const vehicleTitle = decodedData?.decoded
    ? [decodedData.decoded.year, decodedData.decoded.make, decodedData.decoded.model, decodedData.decoded.trim]
        .filter(Boolean)
        .join(" ")
        .trim() || decodedData.decoded.vehicleType || "Vehicle"
    : "";

  const handleCreateDraft = () => {
    if (!vehicleTitle) return;
    draftFetcher.submit(
      { title: vehicleTitle, vin: vin.trim() },
      { method: "POST", encType: "application/json" }
    );
  };

  const handleOpenDraft = () => {
    const id = draftFetcher.data?.product?.id;
    if (!id) return;
    const url = productAdminUrl(shop, id);
    if (url) window.open(url, "_top");
  };

  useEffect(() => {
    const id = draftFetcher.data?.product?.id;
    if (!id) return;
    shopify.toast?.show?.("Draft product created");
    setCreatedProducts((prev) => {
      if (prev.some((d) => d.id === id)) return prev;
      const label =
        vehicleTitle ||
        (draftFetcher.data?.decoded
          ? [draftFetcher.data.decoded.year, draftFetcher.data.decoded.make, draftFetcher.data.decoded.model, draftFetcher.data.decoded.trim]
              .filter(Boolean)
              .join(" ")
              .trim() || "Vehicle"
          : "Draft product");
      return [{ id, label }, ...prev];
    });
  }, [draftFetcher.data?.product?.id, vehicleTitle, draftFetcher.data?.decoded, shopify]);

  const openProductById = (productId) => {
    const url = productAdminUrl(shop, productId);
    if (url) window.open(url, "_top");
  };

  return (
    <s-page heading="VIN Decoder">
      <s-section heading="Decode a vehicle VIN">
        <s-paragraph>
          Enter a 17-character Vehicle Identification Number to decode year, make,
          model, and other details. Data is provided by NHTSA for car dealership
          use.
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          <s-text-field
            label="VIN"
            value={vin}
            onInput={(e) => setVin((e.target?.value ?? "").toUpperCase().slice(0, VIN_LENGTH))}
            placeholder="e.g. 1HGBH41JXMN109186"
            maxLength={VIN_LENGTH}
            helpText={`${vin.length}/${VIN_LENGTH} characters (letters and numbers, no I/O/Q)`}
          />
          <s-button
            variant="primary"
            onClick={handleDecode}
            disabled={vin.trim().length < 8 || isLoading}
            {...(isLoading ? { loading: true } : {})}
          >
            Decode VIN
          </s-button>
          <s-button
            variant="secondary"
            onClick={handleDecodeAndCreateDraft}
            disabled={vin.trim().length < 8 || isLoading || draftFetcher.state === "submitting"}
            {...(draftFetcher.state === "submitting" ? { loading: true } : {})}
          >
            Decode and create draft product
          </s-button>
        </s-stack>
        {(error || draftFetcher.data?.error) && (
          <s-banner tone="critical" slot="after">
            {draftFetcher.data?.error || error}
          </s-banner>
        )}
        {draftFetcher.data?.product?.id && draftFetcher.data?.inventoryError && (
          <s-banner tone="warning" slot="after">
            Draft created, but inventory could not be set to 1: {draftFetcher.data.inventoryError}
          </s-banner>
        )}
      </s-section>
      {decodedData && (
        <DecodedResult
          data={decodedData}
          onCreateDraft={handleCreateDraft}
          onOpenDraft={handleOpenDraft}
          draftFetcher={draftFetcher}
        />
      )}
      <s-section slot="aside" heading="Where to use it">
        <s-paragraph>
          Enter a VIN and click <s-text type="strong">Decode and create draft product</s-text> to
          create a draft product with the vehicle details in one step, or decode first
          then choose &quot;Create draft product&quot; below.
        </s-paragraph>
        <s-paragraph>
          You can also decode and apply vehicle info to a product from the{" "}
          <s-text type="strong">product details page</s-text> in Admin: open a
          car product and click the &quot;VIN Decoder&quot; action.
        </s-paragraph>
      </s-section>
      {createdProducts.length > 0 && (
        <s-section slot="aside" heading="Draft products created">
          <s-paragraph>
            Open a draft product to add price, images, and publish when ready.
          </s-paragraph>
          <s-stack direction="block" gap="tight">
            {createdProducts.map((item) => {
              const url = productAdminUrl(shop, item.id);
              return (
                <s-stack key={item.id} direction="inline" gap="base">
                  {url ? (
                    <a
                      href={url}
                      target="_top"
                      rel="noopener noreferrer"
                      style={{ color: "var(--p-color-text-link)", textDecoration: "underline", fontWeight: 500 }}
                    >
                      {item.label}
                    </a>
                  ) : (
                    <s-button
                      variant="tertiary"
                      onClick={() => openProductById(item.id)}
                    >
                      {item.label}
                    </s-button>
                  )}
                </s-stack>
              );
            })}
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
