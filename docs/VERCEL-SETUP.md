# Vercel setup for vin-decoder app

The app is already **linked** to Vercel: `carlos-gonzalezs-projects-4bd79563/vin-decoder`. To get a successful deploy and test the app (and fix the "Method Not Allowed" on the reels toggle), add environment variables and deploy.

## 1. Add environment variables in Vercel

1. Open: **https://vercel.com/carlos-gonzalezs-projects-4bd79563/vin-decoder/settings/environment-variables**
2. Click **Add Environment Variable** and add the following (for **Production**, **Preview**, and **Development**):

| Name | Value | Notes |
|------|--------|--------|
| `DATABASE_URL` | Your **Supabase Postgres** connection string | Supabase → Project Settings → Database → Connection string (URI). Use the **connection pooling** URL (port 6543) for serverless. Create a new Supabase project for the app or use the same one as reels (Session table will live in `public`). |
| `SHOPIFY_API_KEY` | From `shopify app env show` | Same as `client_id` in shopify.app.toml |
| `SHOPIFY_API_SECRET` | From `shopify app env show` | Keep secret |
| `SCOPES` | From `shopify app env show` | e.g. `write_products,write_inventory,read_inventory,read_locations` |
| `SHOPIFY_APP_URL` | `https://vin-decoder-xxx.vercel.app` | **After first deploy**, set this to your real Vercel app URL, then redeploy. |
| `REELS_API_URL` | Your Reels API base URL | e.g. `https://instagram-reels-api-xxx.vercel.app` |
| `REELS_ADMIN_SECRET` | Same as in Reels API project | For PATCH reels (show on homepage) |

3. Save each variable.

## 2. Deploy

- **Option A:** Push to the connected GitHub repo; Vercel will build and deploy automatically.
- **Option B:** From the project root run: `npx vercel --prod` (deploys from local source).

After the first deploy, set `SHOPIFY_APP_URL` to the deployed URL (e.g. `https://vin-decoder-xxx.vercel.app`) in Vercel env vars and redeploy.

## 3. Point Shopify at the Vercel app

1. In `shopify.app.toml` set:
   - `application_url` = your Vercel URL (e.g. `https://vin-decoder-xxx.vercel.app`)
   - `[auth]` → `redirect_urls` = `https://vin-decoder-xxx.vercel.app/api/auth`
2. Run: `shopify app deploy`

## 4. Test the app (no tunnel)

1. In **Shopify Admin** (your store), open **Apps** → your app.
2. Go to **Shoppable Reels** and toggle **Show on homepage** on a reel.
3. Requests go to the Vercel app URL (no tunnel), so the previous "Method Not Allowed" (405) should be resolved.

## Supabase: Session table for the app

The app uses Prisma with a **Session** table (Shopify app sessions). Use a **Postgres** database:

- **New Supabase project:** Create a project, get the connection string, run locally once: `DATABASE_URL="postgresql://..." npx prisma migrate deploy`, then use the same `DATABASE_URL` in Vercel.
- **Same Supabase as reels:** Use the same project’s connection string; the app will create the `Session` table in the `public` schema (reels use their own tables).

Use the **pooled** connection string (port **6543**) in Vercel for serverless.
