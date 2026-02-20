/**
 * Ensures VIN Decoder product metafield definitions exist.
 * Call once when the app loads; safe to call repeatedly (ignores "already exists").
 * @param {import("@shopify/shopify-api").AdminApiContext["graphql"]} graphql
 * @returns {Promise<{ ok: boolean; errors?: string[] }>}
 */
export async function ensureVinDecoderMetafieldDefinitions(graphql) {
  const definitions = [
    {
      name: "VIN",
      namespace: "vin_decoder",
      key: "vin",
      type: "single_line_text_field",
      description: "Vehicle Identification Number (from VIN Decoder app).",
      ownerType: "PRODUCT",
    },
    {
      name: "VIN decoded data",
      namespace: "vin_decoder",
      key: "decoded",
      type: "json",
      description: "Full VIN decode result: year, make, model, trim, etc. (from VIN Decoder app).",
      ownerType: "PRODUCT",
    },
    {
      name: "Vehicle year",
      namespace: "vin_decoder",
      key: "year",
      type: "single_line_text_field",
      description: "Vehicle year from VIN decode (e.g. 2020). Used for storefront collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Vehicle make",
      namespace: "vin_decoder",
      key: "make",
      type: "single_line_text_field",
      description: "Vehicle make from VIN decode (e.g. Honda, Ford). Use for automated collections by make.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Vehicle model",
      namespace: "vin_decoder",
      key: "model",
      type: "single_line_text_field",
      description: "Vehicle model from VIN decode (e.g. Accord, Silverado). Used for storefront collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Mileage",
      namespace: "vin_decoder",
      key: "mileage",
      type: "number_integer",
      description: "Vehicle mileage (odometer). Used for collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Drivetrain",
      namespace: "vin_decoder",
      key: "drivetrain",
      type: "single_line_text_field",
      description: "Drive type from VIN decode (e.g. AWD, FWD, RWD). Used for collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Fuel type",
      namespace: "vin_decoder",
      key: "fuel_type",
      type: "single_line_text_field",
      description: "Fuel type from VIN decode (e.g. Gasoline, Diesel). Used for collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    {
      name: "Title brand",
      namespace: "vin_decoder",
      key: "title_status",
      type: "single_line_text_field",
      description: "Vehicle title type: Salvage, Clean, Rebuilt, or Junk. Used for collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
      validations: [
        { name: "choices", value: '["Salvage","Clean","Rebuilt","Junk"]' },
      ],
    },
    {
      name: "Transmission",
      namespace: "vin_decoder",
      key: "transmission",
      type: "single_line_text_field",
      description: "Transmission from VIN decode (e.g. Automatic, Manual). Used for collection filters.",
      ownerType: "PRODUCT",
      useAsCollectionCondition: true,
    },
    // Shop-level: show/hide Shoppable Reels section on storefront homepage (controlled from app)
    {
      name: "Show reels on store homepage",
      namespace: "vin_decoder",
      key: "show_reels_on_homepage",
      type: "boolean",
      description: "When true, the Shoppable Reels section is shown on the store homepage. Toggle in app Shoppable Reels page.",
      ownerType: "SHOP",
      access: { storefront: "PUBLIC_READ" },
    },
  ];

  const errors = [];
  for (const definition of definitions) {
    const response = await graphql(
      `#graphql
      mutation CreateVinDecoderMetafieldDefinition($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition { id name }
          userErrors { field message code }
        }
      }`,
      { variables: { definition } }
    );
    const json = await response.json();
    const payload = json?.data?.metafieldDefinitionCreate;
    if (payload?.userErrors?.length) {
      const alreadyExists = payload.userErrors.some(
        (e) => e.code === "TAKEN" || e.message?.toLowerCase().includes("already exists")
      );
      if (!alreadyExists) {
        errors.push(...payload.userErrors.map((e) => e.message));
      }
    }
  }

  // Pin "Title brand" (vehicle title type) so it shows on the product Add/Edit form
  const pinResponse = await graphql(
    `#graphql
    mutation PinTitleMetafield($identifier: MetafieldDefinitionIdentifierInput!) {
      metafieldDefinitionPin(identifier: $identifier) {
        pinnedDefinition { name key namespace pinnedPosition }
        userErrors { field message }
      }
    }`,
    {
      variables: {
        identifier: { ownerType: "PRODUCT", namespace: "vin_decoder", key: "title_status" },
      },
    }
  );
  const pinJson = await pinResponse.json();
  const pinPayload = pinJson?.data?.metafieldDefinitionPin;
  if (pinPayload?.userErrors?.length) {
    // Already pinned or not found is OK; log but don't fail
    const nonFatal = pinPayload.userErrors.every(
      (e) => e.message?.toLowerCase().includes("already") || e.message?.toLowerCase().includes("pinned")
    );
    if (!nonFatal) {
      errors.push(...pinPayload.userErrors.map((e) => e.message));
    }
  }

  return { ok: errors.length === 0, errors: errors.length ? errors : undefined };
}

const SHOP_REELS_HOMEPAGE_NAMESPACE = "vin_decoder";
const SHOP_REELS_HOMEPAGE_KEY = "show_reels_on_homepage";

/**
 * Gets the "show reels on store homepage" shop metafield value (true = show, false = hide). Default true if unset.
 * @param {import("@shopify/shopify-api").AdminApiContext["graphql"]} graphql
 * @returns {Promise<boolean>}
 */
export async function getShowReelsOnHomepage(graphql) {
  const response = await graphql(
    `#graphql
    query GetShowReelsOnHomepage {
      shop {
        metafield(namespace: "${SHOP_REELS_HOMEPAGE_NAMESPACE}", key: "${SHOP_REELS_HOMEPAGE_KEY}") {
          value
        }
      }
    }`
  );
  const json = await response.json();
  const value = json?.data?.shop?.metafield?.value;
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  return true; // default show when unset
}

/**
 * Sets the "show reels on store homepage" shop metafield.
 * @param {import("@shopify/shopify-api").AdminApiContext["graphql"]} graphql
 * @param {boolean} show
 * @returns {Promise<{ ok: boolean; error?: string }>}
 */
export async function setShowReelsOnHomepage(graphql, show) {
  const shopRes = await graphql(`#graphql
    query { shop { id } }
  `);
  const shopJson = await shopRes.json();
  const shopId = shopJson?.data?.shop?.id;
  if (!shopId) return { ok: false, error: "Could not get shop id" };

  const response = await graphql(
    `#graphql
    mutation SetShowReelsOnHomepage($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id value }
        userErrors { field message }
      }
    }`,
    {
      variables: {
        metafields: [
          {
            namespace: SHOP_REELS_HOMEPAGE_NAMESPACE,
            key: SHOP_REELS_HOMEPAGE_KEY,
            type: "boolean",
            value: String(show),
            ownerId: shopId,
          },
        ],
      },
    }
  );
  const json = await response.json();
  const payload = json?.data?.metafieldsSet;
  if (payload?.userErrors?.length) {
    return { ok: false, error: payload.userErrors.map((e) => e.message).join(", ") };
  }
  return { ok: true };
}
