import { useEffect, useState } from "react";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";
import { ensureVinDecoderMetafieldDefinitions } from "../metafields.server";

export const config = { runtime: "nodejs" };

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const isWebhook = url.pathname.includes("/webhooks/") && request.method === "POST";
  if (isWebhook) {
    return { apiKey: process.env.SHOPIFY_API_KEY || "" };
  }
  const { admin } = await authenticate.admin(request);
  await ensureVinDecoderMetafieldDefinitions(admin.graphql);
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData();
  const [showFallback, setShowFallback] = useState(true);

  useEffect(() => {
    setShowFallback(false);
  }, []);

  return (
    <AppProvider embedded apiKey={apiKey}>
      {/* Visible fallback only until app has mounted, so iframe is never fully blank */}
      {showFallback && (
        <div
          style={{
            padding: "1rem 1.5rem",
            fontSize: "1rem",
            color: "#202223",
            fontFamily: "system-ui, sans-serif",
            background: "#fff",
            minHeight: "4rem",
          }}
          data-app-fallback
        >
          <strong>VIN Decoder</strong>
          <span style={{ color: "#6d7175", marginLeft: "0.5rem" }}>Loading app…</span>
        </div>
      )}
      <s-app-nav>
        <s-link href="/admin">VIN Decoder</s-link>
        <s-link href="/admin/reels">Shoppable Reels</s-link>
        <s-link href="/admin/additional">Additional page</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const isRedirect =
    error?.constructor?.name === "ErrorResponse" ||
    error?.constructor?.name === "ErrorResponseImpl";
  if (isRedirect) return boundary.error(error);
  return (
    <div
      style={{
        padding: "2rem",
        fontFamily: "sans-serif",
        color: "#202223",
        maxWidth: "40rem",
      }}
    >
      <h2 style={{ marginTop: 0 }}>VIN Decoder</h2>
      <p>Something went wrong. Try reopening the app from Shopify Admin.</p>
    </div>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
