import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { LRUCache } from "lru-cache";
import { authenticate } from "../shopify.server";
import { fetchJsonWithPolicy, logServerError } from "../http.server.js";
import { getShowReelsOnHomepage, setShowReelsOnHomepage } from "../metafields.server";
import {
  enforceRateLimit,
  isValidProductHandle,
  isValidReelId,
  normalizeProductHandle,
  normalizeReelId,
} from "../security.server.js";

let REELS_API_URL = (process.env.REELS_API_URL || "").trim().replace(/\/api\/reels\/?$/i, "") || "";
const REELS_ADMIN_SECRET = process.env.REELS_ADMIN_SECRET || "";
const reelsReadCache = new LRUCache({ max: 50, ttl: 15_000 });

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  let showReelsOnHomepage = true;
  try {
    showReelsOnHomepage = await getShowReelsOnHomepage(admin.graphql);
  } catch (_) {}
  if (!REELS_API_URL) {
    return { reels: [], reelsApiUrl: null, configured: false, showReelsOnHomepage };
  }
  const cacheKey = `reels:${session?.shop || "unknown"}`;
  const cached = reelsReadCache.get(cacheKey);
  if (cached) {
    return { ...cached, showReelsOnHomepage };
  }
  try {
    const url = `${REELS_API_URL.replace(/\/$/, "")}/api/reels`;
    const api = await fetchJsonWithPolicy(url, {
      headers: { Accept: "application/json", "Cache-Control": "no-cache", Pragma: "no-cache" },
      retries: 1,
      timeoutMs: 9000,
    });
    if (!api.ok) {
      return {
        reels: [],
        reelsApiUrl: REELS_API_URL,
        configured: true,
        error: "Could not load reels right now.",
        showReelsOnHomepage,
      };
    }
    const payload = {
      reels: api.data?.reels || [],
      reelsApiUrl: REELS_API_URL,
      configured: true,
      showReelsOnHomepage,
    };
    reelsReadCache.set(cacheKey, payload);
    return payload;
  } catch (err) {
    logServerError("admin.reels.loader", err, { shop: session?.shop });
    return { reels: [], reelsApiUrl: REELS_API_URL, configured: true, error: "Could not load reels.", showReelsOnHomepage };
  }
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = form.get("intent");
  const limited = enforceRateLimit(request, {
    scope: "admin.reels.action",
    limit: 30,
    windowMs: 60_000,
    keyParts: [session?.shop || "unknown", String(intent || "")],
  });
  if (!limited.ok) {
    return Response.json(
      { ok: false, error: "Too many requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }
    );
  }

  if (intent === "toggle_reels_on_homepage") {
    const show = form.get("show_reels_on_homepage") === "true";
    const result = await setShowReelsOnHomepage(admin.graphql, show);
    if (!result.ok) return Response.json({ ok: false, error: result.error }, { status: 400 });
    reelsReadCache.delete(`reels:${session?.shop || "unknown"}`);
    return Response.json({ ok: true, show_reels_on_homepage: show });
  }

  if (intent === "sync_reels") {
    if (!REELS_API_URL) {
      return Response.json({ ok: false, error: "Missing REELS_API_URL" }, { status: 500 });
    }
    try {
      const base = REELS_API_URL.replace(/\/$/, "");
      const authHeader = REELS_ADMIN_SECRET ? { Authorization: `Bearer ${REELS_ADMIN_SECRET}` } : {};
      const api = await fetchJsonWithPolicy(`${base}/api/sync`, {
        method: "GET",
        headers: { Accept: "application/json", ...authHeader },
        retries: 1,
        timeoutMs: 12_000,
      });
      const data = api.data || {};
      if (!api.ok) {
        const message =
          api.status === 401
            ? "Reels API returned Unauthorized. Set REELS_ADMIN_SECRET to the same value on both the main app and the Reels API (Vercel env), then redeploy."
            : data?.error || data?.message || "Sync failed.";
        return Response.json(
          { ok: false, error: message },
          { status: api.status === 401 ? 401 : api.status >= 400 ? api.status : 502 }
        );
      }
      reelsReadCache.delete(`reels:${session?.shop || "unknown"}`);
      return Response.json({ ok: true, synced: true, inserted: data?.inserted ?? 0, reels: data?.reels ?? [] });
    } catch (err) {
      logServerError("admin.reels.sync", err, { shop: session?.shop });
      return Response.json({ ok: false, error: `Sync request failed: ${err.message}` }, { status: 502 });
    }
  }

  if (!REELS_API_URL || !REELS_ADMIN_SECRET) {
    return Response.json({ error: "Reels API not configured (REELS_API_URL, REELS_ADMIN_SECRET)" }, { status: 500 });
  }
  const reelId = normalizeReelId(form.get("reel_id"));
  const base = REELS_API_URL.replace(/\/$/, "");
  const authHeader = REELS_ADMIN_SECRET ? { Authorization: `Bearer ${REELS_ADMIN_SECRET}` } : {};

  if (intent === "set_homepage") {
    const showOnHomepage = form.get("show_on_homepage") === "true";
    if (!isValidReelId(reelId)) return Response.json({ ok: false, error: "Invalid reel_id" }, { status: 400 });
    try {
      const api = await fetchJsonWithPolicy(`${base}/api/reels?id=${encodeURIComponent(reelId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader },
        body: JSON.stringify({ show_on_homepage: showOnHomepage }),
        retries: 1,
        timeoutMs: 9000,
      });
      const data = api.data || {};
      if (!api.ok) {
        const message = data?.error || data?.message || "Reels API request failed.";
        return Response.json({ ok: false, error: message }, { status: api.status >= 400 ? api.status : 502 });
      }
      reelsReadCache.delete(`reels:${session?.shop || "unknown"}`);
      return Response.json({ ok: true, show_on_homepage: data.show_on_homepage === true });
    } catch (err) {
      logServerError("admin.reels.set_homepage", err, { shop: session?.shop, reelId });
      return Response.json({ ok: false, error: `Reels API request failed: ${err.message}` }, { status: 502 });
    }
  }

  const productHandle = normalizeProductHandle(form.get("product_handle"));
  if (!isValidReelId(reelId) || !isValidProductHandle(productHandle)) {
    return Response.json({ error: "Missing reel_id or product_handle" }, { status: 400 });
  }
  if (intent === "add") {
    try {
      const api = await fetchJsonWithPolicy(`${base}/api/reel-products`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader },
        body: JSON.stringify({ reel_id: reelId, product_handle: productHandle }),
        retries: 1,
        timeoutMs: 9000,
      });
      const data = api.data || {};
      if (!api.ok) return Response.json(data, { status: api.status });
      reelsReadCache.delete(`reels:${session?.shop || "unknown"}`);
      return Response.json(data);
    } catch (err) {
      logServerError("admin.reels.add_product", err, { shop: session?.shop, reelId });
      return Response.json({ error: "Reels API request failed." }, { status: 502 });
    }
  }
  if (intent === "remove") {
    try {
      const api = await fetchJsonWithPolicy(
        `${base}/api/reel-products?reel_id=${encodeURIComponent(reelId)}&product_handle=${encodeURIComponent(productHandle)}`,
        { method: "DELETE", headers: authHeader, retries: 1, timeoutMs: 9000 }
      );
      const data = api.data || {};
      if (!api.ok) return Response.json(data, { status: api.status });
      reelsReadCache.delete(`reels:${session?.shop || "unknown"}`);
      return Response.json(data);
    } catch (err) {
      logServerError("admin.reels.remove_product", err, { shop: session?.shop, reelId });
      return Response.json({ error: "Reels API request failed." }, { status: 502 });
    }
  }
  return Response.json({ error: "Invalid intent" }, { status: 400 });
};

function ReelCard({ reel, shopify, onActionSuccess }) {
  const fetcher = useFetcher();
  const homepageFetcher = useFetcher();
  const productHandles = reel.product_handles || [];
  const isBusy = fetcher.state === "submitting" || fetcher.state === "loading";
  const isHomepageBusy = homepageFetcher.state === "submitting" || homepageFetcher.state === "loading";
  const [newHandle, setNewHandle] = useState("");
  const [pickerLoading, setPickerLoading] = useState(false);
  const justAdded = fetcher.state === "idle" && fetcher.data?.ok && fetcher.formData?.get("reel_id") === reel.id && fetcher.formData?.get("intent") === "add";
  const isSetHomepageForThisReel = homepageFetcher.formData?.get("intent") === "set_homepage" && homepageFetcher.formData?.get("reel_id") === reel.id;
  const homepageError = isSetHomepageForThisReel && homepageFetcher.data && !homepageFetcher.data.ok && homepageFetcher.data.error;
  const showOnHomepage = reel.show_on_homepage === true;
  const [optimisticHomepage, setOptimisticHomepage] = useState(null);
  const effectiveHomepage = optimisticHomepage !== null ? optimisticHomepage : showOnHomepage;

  useEffect(() => {
    if (justAdded) setNewHandle("");
  }, [justAdded]);

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.ok && onActionSuccess) {
      onActionSuccess();
    }
  }, [fetcher.state, fetcher.data?.ok, onActionSuccess]);

  useEffect(() => {
    if (homepageFetcher.state === "idle" && isSetHomepageForThisReel && homepageFetcher.data?.ok && onActionSuccess) {
      setOptimisticHomepage(null);
      onActionSuccess();
    }
  }, [homepageFetcher.state, isSetHomepageForThisReel, homepageFetcher.data?.ok, onActionSuccess]);

  useEffect(() => {
    if (homepageFetcher.state === "idle" && isSetHomepageForThisReel && homepageFetcher.data && !homepageFetcher.data.ok) {
      setOptimisticHomepage(null);
    }
  }, [homepageFetcher.state, isSetHomepageForThisReel, homepageFetcher.data]);

  const handleSelectProduct = async () => {
    if (!shopify?.resourcePicker || isBusy || pickerLoading) return;
    setPickerLoading(true);
    try {
      const selected = await shopify.resourcePicker({
        type: "product",
        action: "select",
        multiple: true,
      });
      if (selected && Array.isArray(selected) && selected.length > 0) {
        const product = selected[0];
        const handle = product?.handle ? String(product.handle).trim().toLowerCase() : null;
        if (handle) {
          fetcher.submit(
            { intent: "add", reel_id: reel.id, product_handle: handle },
            { method: "post" }
          );
        }
      }
    } catch (err) {
      console.error("Resource picker error:", err);
    } finally {
      setPickerLoading(false);
    }
  };

  const handleAdd = (e) => {
    e.preventDefault();
    const handle = String(newHandle).trim();
    if (!handle) return;
    fetcher.submit(
      { intent: "add", reel_id: reel.id, product_handle: handle },
      { method: "post" }
    );
  };

  const isAddForThisReel = fetcher.formData?.get("intent") === "add" && fetcher.formData?.get("reel_id") === reel.id;
  const isRemoveForThisReel = fetcher.formData?.get("intent") === "remove" && fetcher.formData?.get("reel_id") === reel.id;
  const addError = isAddForThisReel && fetcher.data && !fetcher.data.ok && fetcher.data.error;
  const addSuccess = isAddForThisReel && fetcher.data?.ok;
  const removeError = isRemoveForThisReel && fetcher.data && !fetcher.data.ok && fetcher.data.error;
  const primaryHandle = productHandles[0] || "";

  return (
    <div className="reel-ui-card">
      <div className="reel-ui-card-top">
        <div className="reel-ui-meta">
          <span className="reel-ui-handle" aria-hidden="true">⋮⋮</span>
          <span className="reel-ui-platform-badge">IG</span>
          <span>Instagram Reel</span>
        </div>
        <fetcher.Form method="post" style={{ display: "inline-flex" }}>
          {primaryHandle ? (
            <>
              <input type="hidden" name="intent" value="remove" />
              <input type="hidden" name="reel_id" value={reel.id} />
              <input type="hidden" name="product_handle" value={primaryHandle} />
              <button type="submit" className="reel-ui-trash" disabled={isBusy} aria-label="Unlink product">
                <span aria-hidden="true">🗑</span>
              </button>
            </>
          ) : (
            <span className="reel-ui-trash reel-ui-trash--muted" aria-hidden="true">🗑</span>
          )}
        </fetcher.Form>
      </div>

      <div className="reel-ui-thumb-wrap">
        {reel.thumbnail_url ? (
          <img src={reel.thumbnail_url} alt="" className="reel-ui-thumb" />
        ) : (
          <span className="reel-ui-empty">No preview</span>
        )}
        <span className="reel-ui-play" aria-hidden="true">▶</span>
      </div>

      <div className="reel-ui-actions">
        <div
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.preventDefault();
            if (isHomepageBusy) return;
            const next = !effectiveHomepage;
            setOptimisticHomepage(next);
            homepageFetcher.submit(
              { intent: "set_homepage", reel_id: reel.id, show_on_homepage: next ? "true" : "false" },
              { method: "post" }
            );
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (isHomepageBusy) return;
              const next = !effectiveHomepage;
              setOptimisticHomepage(next);
              homepageFetcher.submit(
                { intent: "set_homepage", reel_id: reel.id, show_on_homepage: next ? "true" : "false" },
                { method: "post" }
              );
            }
          }}
          className="reel-ui-home-toggle"
          aria-checked={effectiveHomepage}
          aria-label="Show on homepage"
        >
          <input
            type="checkbox"
            id={`homepage-${reel.id}`}
            checked={effectiveHomepage}
            disabled={isHomepageBusy}
            readOnly
            style={{ width: 14, height: 14, pointerEvents: "none" }}
          />
          <span>Show on homepage</span>
        </div>

        <s-button
          variant={primaryHandle ? "secondary" : "primary"}
          size="slim"
          onClick={handleSelectProduct}
          disabled={isBusy || pickerLoading || !shopify?.resourcePicker}
          {...(pickerLoading ? { loading: true } : {})}
        >
          {primaryHandle ? "Relink Product" : "Link Product"}
        </s-button>
      </div>

      {(homepageError || addError || removeError || addSuccess || productHandles.length > 1) && (
        <div className="reel-ui-feedback">
          {homepageError && (
            <s-banner tone="critical">
              {typeof homepageError === "string" ? homepageError : "Could not update homepage state."}
            </s-banner>
          )}
          {removeError && (
            <s-banner tone="critical">
              {typeof removeError === "string" ? removeError : "Could not remove product."}
            </s-banner>
          )}
          {addError && (
            <s-banner tone="critical">
              {typeof addError === "string" ? addError : "Could not link product."}
            </s-banner>
          )}
          {addSuccess && (
            <s-banner tone="success">Product linked.</s-banner>
          )}
          {productHandles.length > 1 && (
            <details className="reel-ui-details">
              <summary>{productHandles.length} linked products</summary>
              <div className="reel-ui-tag-list">
                {productHandles.map((productHandle) => (
                  <div key={productHandle} className="reel-ui-tag">
                    <span>{productHandle}</span>
                    <fetcher.Form method="post" style={{ display: "inline" }}>
                      <input type="hidden" name="intent" value="remove" />
                      <input type="hidden" name="reel_id" value={reel.id} />
                      <input type="hidden" name="product_handle" value={productHandle} />
                      <button type="submit" disabled={isBusy} className="reel-ui-tag-remove">
                        Remove
                      </button>
                    </fetcher.Form>
                  </div>
                ))}
              </div>
            </details>
          )}
          <form onSubmit={handleAdd} className="reel-ui-handle-form">
            <input
              type="text"
              value={newHandle}
              onChange={(e) => setNewHandle(e.target.value)}
              placeholder="Add by product handle"
              className="reel-ui-handle-input"
            />
            <button type="submit" disabled={isBusy} className="reel-ui-handle-btn">
              Add
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

export default function ReelsPage() {
  const { reels, configured, error, showReelsOnHomepage: initialShowReels, reelsApiUrl } = useLoaderData() ?? {};
  const revalidator = useRevalidator();
  const revalidateTimerRef = useRef(null);
  const shopify = useAppBridge();
  const homepageToggleFetcher = useFetcher();
  const [optimisticShow, setOptimisticShow] = useState(initialShowReels ?? true);
  const showReelsOnHomepage = optimisticShow ?? initialShowReels ?? true;
  const toggleBusy = homepageToggleFetcher.state === "submitting" || homepageToggleFetcher.state === "loading";
  const syncFetcher = useFetcher();
  const syncBusy = syncFetcher.state !== "idle";

  const scheduleRevalidate = useCallback(() => {
    if (revalidateTimerRef.current) return;
    revalidateTimerRef.current = setTimeout(() => {
      revalidateTimerRef.current = null;
      revalidator.revalidate();
    }, 250);
  }, [revalidator]);

  useEffect(() => {
    if (homepageToggleFetcher.state === "idle" && homepageToggleFetcher.data?.ok) {
      setOptimisticShow(homepageToggleFetcher.data.show_reels_on_homepage);
      scheduleRevalidate();
    }
  }, [homepageToggleFetcher.state, homepageToggleFetcher.data, scheduleRevalidate]);

  useEffect(() => () => {
    if (revalidateTimerRef.current) clearTimeout(revalidateTimerRef.current);
  }, []);

  const handleHomepageToggle = () => {
    const next = !showReelsOnHomepage;
    setOptimisticShow(next);
    homepageToggleFetcher.submit(
      { intent: "toggle_reels_on_homepage", show_reels_on_homepage: next ? "true" : "false" },
      { method: "post" }
    );
  };

  if (!configured) {
    return (
      <s-page heading="Shoppable Reels" inlineSize="large">
        <s-banner tone="warning">
          Set <code>REELS_API_URL</code> and <code>REELS_ADMIN_SECRET</code> in your app environment (e.g. .env or
          Shopify CLI) and redeploy. REELS_API_URL should be your Vercel API base (e.g.
          https://instagram-reels-api-mu.vercel.app). Add the same REELS_ADMIN_SECRET in Vercel env for
          reel-products API.
        </s-banner>
      </s-page>
    );
  }

  return (
    <s-page heading="Shoppable Reels" inlineSize="large">
      <style>{`
        .reels-ui-shell { display: flex; flex-direction: column; gap: 16px; }
        .reels-connections { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
        .reels-connection-card {
          background: #fff;
          border: 1px solid #e3e3e3;
          border-radius: 12px;
          padding: 14px 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .reels-connection-left { display: inline-flex; align-items: center; gap: 10px; }
        .reels-platform-icon {
          width: 30px;
          height: 30px;
          border-radius: 8px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 13px;
          font-weight: 700;
          border: 1px solid #dadbdd;
          color: #202223;
          background: #f6f6f7;
        }
        .reels-platform-icon--instagram { color: #a33474; }
        .reels-platform-icon--tiktok { color: #111; }
        .reels-connection-meta { display: flex; flex-direction: column; gap: 2px; }
        .reels-connection-title { font-weight: 700; color: #202223; font-size: 14px; }
        .reels-connection-subtitle { color: #6d7175; font-size: 13px; }
        .reels-connection-btn {
          border: 1px solid #c8ccd0;
          border-radius: 10px;
          background: #fff;
          padding: 8px 13px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .reels-connection-btn:disabled { opacity: 0.65; cursor: not-allowed; }
        .reels-connection-btn--dark {
          background: #111317;
          color: #fff;
          border-color: #111317;
        }
        .reels-gallery {
          background: #fff;
          border: 1px solid #e3e3e3;
          border-radius: 14px;
          padding: 16px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .reels-gallery-title { font-weight: 700; font-size: 22px; margin: 0; color: #202223; }
        .reels-gallery-subtitle { margin: 0; color: #6d7175; font-size: 13px; }
        .reels-grid {
          display: grid;
          gap: 14px;
          align-items: stretch;
          width: 100%;
          grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
        }
        .reel-ui-card {
          background: #fff;
          border: 1px solid #dfdfdf;
          border-radius: 12px;
          padding: 10px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          min-height: 560px;
          height: 100%;
        }
        .reel-ui-card-top { display: flex; align-items: center; justify-content: space-between; }
        .reel-ui-meta { display: inline-flex; align-items: center; gap: 7px; color: #3d3f43; font-size: 13px; font-weight: 600; }
        .reel-ui-handle { color: #8a8d91; letter-spacing: -1px; font-weight: 700; font-size: 13px; }
        .reel-ui-platform-badge {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 20px;
          height: 20px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 700;
          color: #a33474;
          background: #f9eef5;
          border: 1px solid #f1d4e4;
        }
        .reel-ui-trash { border: none; background: transparent; cursor: pointer; color: #a24545; font-size: 14px; }
        .reel-ui-trash--muted { opacity: 0.35; }
        .reel-ui-thumb-wrap {
          position: relative;
          border-radius: 12px;
          overflow: hidden;
          background: #f4f4f5;
          aspect-ratio: 9 / 16;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .reel-ui-thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
        .reel-ui-empty { color: #8c9196; font-size: 13px; }
        .reel-ui-play {
          position: absolute;
          inset: auto auto 50% 50%;
          transform: translate(-50%, 50%);
          width: 44px;
          height: 44px;
          border-radius: 999px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: rgba(255,255,255,0.9);
          color: #25272b;
          box-shadow: 0 2px 8px rgba(0,0,0,0.14);
          font-size: 16px;
        }
        .reel-ui-actions { display: flex; flex-direction: column; gap: 8px; }
        .reel-ui-home-toggle {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          font-size: 12px;
          color: #4f5257;
          cursor: pointer;
        }
        .reel-ui-feedback { display: flex; flex-direction: column; gap: 8px; margin-top: auto; }
        .reel-ui-details summary { cursor: pointer; font-size: 12px; color: #6d7175; }
        .reel-ui-tag-list { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
        .reel-ui-tag {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 4px 7px;
          background: #f6f6f7;
          border-radius: 6px;
          font-size: 11px;
        }
        .reel-ui-tag-remove {
          border: none;
          background: transparent;
          color: #c73535;
          font-size: 10px;
          cursor: pointer;
          padding: 0;
        }
        .reel-ui-handle-form { display: flex; gap: 6px; flex-wrap: wrap; }
        .reel-ui-handle-input {
          min-width: 160px;
          flex: 1;
          border: 1px solid #c9cccf;
          border-radius: 8px;
          padding: 7px 10px;
          font-size: 12px;
        }
        .reel-ui-handle-btn {
          border: 1px solid #c9cccf;
          border-radius: 8px;
          background: #fff;
          padding: 7px 11px;
          font-size: 12px;
          cursor: pointer;
        }
      `}</style>
      <s-section heading="Store homepage">
        {homepageToggleFetcher.data && !homepageToggleFetcher.data.ok && (
          <s-banner tone="critical" style={{ marginBottom: 12 }}>
            {homepageToggleFetcher.data.error || "Could not update setting."}
          </s-banner>
        )}
        <div
          role="button"
          tabIndex={0}
          onClick={(e) => { e.preventDefault(); if (!toggleBusy) handleHomepageToggle(); }}
          onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !toggleBusy) { e.preventDefault(); handleHomepageToggle(); } }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            cursor: toggleBusy ? "not-allowed" : "pointer",
            opacity: toggleBusy ? 0.7 : 1,
          }}
          aria-checked={showReelsOnHomepage}
          aria-label="Show reels on store homepage"
        >
          <input
            type="checkbox"
            checked={!!showReelsOnHomepage}
            disabled={toggleBusy}
            readOnly
            style={{ width: 18, height: 18, pointerEvents: "none" }}
          />
          <span style={{ fontSize: 14, color: "#202223" }}>Show reels on store homepage</span>
        </div>
        <p style={{ margin: "8px 0 0", fontSize: 13, color: "#6d7175" }}>
          When on, the Shoppable Reels section appears on your store’s homepage (Shopify home). When off, it is hidden there.
        </p>
      </s-section>
      <s-section heading="Link products to reels">
        <div className="reels-ui-shell">
          <div className="reels-connections">
            <div className="reels-connection-card">
              <div className="reels-connection-left">
                <span className="reels-platform-icon reels-platform-icon--instagram" aria-hidden="true">IG</span>
                <div className="reels-connection-meta">
                  <span className="reels-connection-title">Instagram</span>
                  <span className="reels-connection-subtitle">{reels?.length ? "@connected" : "Connected (no reels yet)"}</span>
                </div>
              </div>
              <syncFetcher.Form method="post">
                <input type="hidden" name="intent" value="sync_reels" />
                <button type="submit" className="reels-connection-btn" disabled={syncBusy}>
                  {syncBusy ? "Importing..." : "Import"}
                </button>
              </syncFetcher.Form>
            </div>
            <div className="reels-connection-card">
              <div className="reels-connection-left">
                <span className="reels-platform-icon reels-platform-icon--tiktok" aria-hidden="true">TT</span>
                <div className="reels-connection-meta">
                  <span className="reels-connection-title">TikTok</span>
                  <span className="reels-connection-subtitle">Not connected</span>
                </div>
              </div>
              <button className="reels-connection-btn reels-connection-btn--dark" disabled>
                Connect
              </button>
            </div>
          </div>
          {syncFetcher.data && !syncFetcher.data.ok && (
            <s-banner tone="critical">{syncFetcher.data.error || "Could not sync reels."}</s-banner>
          )}
          {syncFetcher.data?.ok && (
            <s-banner tone="success">Import complete. New reels imported: {syncFetcher.data.inserted ?? 0}</s-banner>
          )}
          <div className="reels-gallery">
            <h3 className="reels-gallery-title">Video Gallery</h3>
            <p className="reels-gallery-subtitle">
              Import videos from your Instagram or TikTok account to display on your store.
            </p>
            {error && (
              <s-banner tone="critical">
                Could not load reels: {error}
              </s-banner>
            )}
            {reels && reels.length === 0 ? (
              <s-banner tone="info">
                No reels yet. Run a sync from your Reels API (
                <a href={reelsApiUrl ? `${reelsApiUrl.replace(/\/$/, "")}/api/sync` : "#"} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>
                  {reelsApiUrl ? `${reelsApiUrl.replace(/\/$/, "")}/api/sync` : "/api/sync"}
                </a>
                ) or add reels in Instagram. Sync returns 200 even when 0 reels are found—check the response for{" "}
                <code>reels</code> and <code>inserted</code>. To confirm the app is reading from the same API, open{" "}
                <a href={reelsApiUrl ? `${reelsApiUrl.replace(/\/$/, "")}/api/reels` : "#"} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>
                  {reelsApiUrl ? `${reelsApiUrl.replace(/\/$/, "")}/api/reels` : "/api/reels"}
                </a>{" "}
                in the browser and check if <code>reels</code> is empty there too.
              </s-banner>
            ) : (
              <div className="reels-grid">
              {reels?.map((reel) => (
                <ReelCard
                  key={reel.id}
                  reel={reel}
                  shopify={shopify}
                  onActionSuccess={scheduleRevalidate}
                />
              ))}
              </div>
            )}
          </div>
        </div>
      </s-section>
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
