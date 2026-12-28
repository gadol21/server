# Meta Leads

A small installable web app (PWA) for Meta Lead Ads. Every new lead from your
Facebook/Instagram lead forms triggers an instant push notification on every
phone or desktop that has turned notifications on. Tapping the notification
opens the lead's page with every form answer and the ad/campaign it came from.

**Stages, delete, and optional CAPI for CRM:** Meta does not expose Leads Center
stages via the public Graph API, and `DELETE /{lead-id}` only removes app-owned
test leads. This app lets you manage a customizable stage pipeline locally
(seeded with `Intake`, `Qualified`, `Converted`, `Lost`, and `Not Qualified`),
filter leads by stage, move leads between stages (with undo), and delete leads
locally with a 120-day tombstone so sync and webhook retries never resurrect
them (while also attempting a best-effort `DELETE /{lead-id}` on Meta).
Optionally, configuring Conversions API for CRM sends one-way stage events back
to Meta Ads after a configurable undo delay.

## How it works

```
Meta lead form ──webhook (leadgen)──▶ /webhook ──Graph API──▶ full lead
                                          │
                                          ├─▶ saved to data/db.json (stages + tombstones)
                                          ├─▶ Web Push to every subscribed device
                                          │        │
                                          │  tap ──┴─▶ /leads/<id> in the PWA
                                          └─▶ optional CAPI for CRM events (one-way)
```

* `backend/` (Rust, axum): `app.rs` webhook + REST API (leads, stages, delete), `meta.rs` signature check,
  Graph API, and optional CAPI client, `push.rs` Web Push fan-out (expired subscriptions are removed automatically),
  `store.rs` JSON file store (single instance; swap for a database if you scale out). The built frontend is embedded in the binary.
* `frontend/` (TypeScript, Vite): the PWA. `public/sw.js` is the service worker (plain JS, as in budget-tracking).

## Setup

1. **Configure**
   ```sh
   cp .env.example .env
   cargo run -p meta-leads-backend -- vapid     # paste the two keys into .env
   ```
   Fill in the `META_*` values (below).

2. **Meta app, credentials and GitHub secrets**: follow the step-by-step
   [deploy/SETUP-GUIDE.md](deploy/SETUP-GUIDE.md). In short: create a Business app, subscribe the Page object
   to `leadgen` with callback `https://<your-host>/webhook`, generate a never-expiring page token, and put everything
   in the `LEADS_ENV` secret. The app subscribes itself to the Page's `leadgen` field at startup.

3. **Deploy**: pushes to `main` deploy automatically, see [deploy/README.md](deploy/README.md).
   To run it locally (needs Rust and Node.js; HTTPS is required for push and for Meta webhooks):
   ```sh
   cargo run -p meta-leads-backend       # builds the frontend too, serves on :3000
   ```
   or with Docker:
   `docker build -t meta-leads . && docker run --env-file .env -p 3000:3000 -v meta-leads-data:/data meta-leads`

4. **On each phone**: open the site, tap **Enable notifications**.
   On iPhone (iOS 16.4+), first use Share > **Add to Home Screen**, open the
   app from the home screen, then enable notifications. Apple only allows web
   push for installed web apps.

The ⋯ menu has **Turn off notifications on this device**.

Meta is the source of truth and the local file is a cache. **Pull down to refresh** shows the stored leads at once,
then syncs with Meta (a sync asked for within 30 seconds of the last one reuses its result, so pulling often costs
nothing). The sync reads the leads of every form on the Page (up to 200 per form, without notifying), adds new
ones and refreshes stored ones. A stored lead is removed only when it is missing from that list and Meta also
answers "does not exist" when asked for that one lead by id. Nothing is removed when a form could not be read
completely (error, rate limit, or more than 200 leads), when the lead is older than 80 days (Meta stops
serving old leads; for a lead that came by webhook this counts from when it arrived), when Meta lists nothing for a form
but more than 20 of its leads are stored, or when the check itself failed. A stored lead whose form is not on the Page
at all, such as the made-up sample Meta's dashboard Test button sends, gets the same check by id and is removed
when Meta says it does not exist (at most 20 at once). Meta has no webhook for deleted leads, so a deletion
shows up at the next pull. If Meta cannot be reached the old content stays and a message says why. Sync itself never
writes to Meta, and locally deleted leads are tombstoned for 120 days so sync does not re-import them. The server log has `import:` lines saying, per form, why leads were kept or removed.

## Local testing

```sh
cargo test                      # backend (fake Graph API and push service)
cd frontend && npm test         # frontend
```

Without a real lead id the Graph lookup fails, so the lead is shown with only its id and a Retry button.

## Security notes

* Webhook POSTs are rejected unless `X-Hub-Signature-256` matches `META_APP_SECRET`.
* The app has no login of its own: put everything except `/webhook` behind Cloudflare Access (see `deploy/README.md`).
* Lead data is never cached by the service worker; only the app shell is.

## Which Meta credentials are needed

| Credential | Needed for |
|---|---|
| `META_VERIFY_TOKEN` | Meta's one-time webhook handshake. You pick any string. **Required.** |
| `META_APP_SECRET` | Checking the signature on every webhook POST. Without it every delivery is rejected. **Required.** |
| `META_PAGE_ACCESS_TOKEN` | Reading the lead's contents. The webhook only carries ids, so without the token the notification and lead page show just an id. Also used at startup to subscribe the app to the Page (together with `META_PAGE_ID`). **Required for a useful app.** |
| `META_PAGE_ID` | Optional: ignore webhooks for other pages and enable the import. |
| `META_PAGE_<N>_ID`, `META_PAGE_<N>_ACCESS_TOKEN`, `META_PAGE_<N>_NAME` | Multi-Page setup (`N = 1, 2, ...`): configure two or more Facebook Pages. Each Page is subscribed automatically at startup, notifies all subscribed devices, and gets its own tab (plus a combined view) with per-device unseen lead counts. `META_PAGE_<N>_NAME` is optional (fetched from Meta when omitted). |
| `META_CAPI_DATASET_ID`, `META_CAPI_ACCESS_TOKEN` | Optional: enables one-way Conversions API for CRM stage events (sent after `META_CAPI_DELAY_SECS`, default `10`s). Note: does **not** move leads inside Leads Center. |
| `META_CAPI_TEST_EVENT_CODE`, `META_CAPI_EVENT_SOURCE`, `META_CAPI_DELAY_SECS` | Optional CAPI tuning: Events Manager test code, `lead_event_source` label (default `meta-leads`), and undo window in seconds (default `10`). |
| `META_PAGE_<N>_CAPI_DATASET_ID`, `META_PAGE_<N>_CAPI_ACCESS_TOKEN`, `META_PAGE_<N>_CAPI_TEST_EVENT_CODE` | Optional per-Page CAPI overrides (also supported without `_<N>_` for legacy single-page setups). Falls back to global `META_CAPI_*` vars. |
| `CRM_URL`, `META_PAGE_<N>_CRM_URL` | Optional: CRM web app base URL (e.g. `https://crm.example.com`). Shows an **Add to CRM** button on lead detail pages that opens the CRM new-customer dialog prefilled as a vocal lesson student (not saved until you save). |
