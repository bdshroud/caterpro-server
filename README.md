# CaterPro Server (`caterpro-server`)

Production REST API, authentication server, payment gateway verifier, analytics engine, and Gemini AI concierge backend for **CaterPro** — a curated catering service management platform built for Bangladesh.

## Project Overview & Purpose

**CaterPro** solves three core challenges in event catering across Bangladesh: opaque pricing, unreliable booking commitments, and upfront deposit risk. The backend enforces a strict **Pay After Service Completion** workflow, locks package menus and per-person BDT pricing into immutable booking snapshots, verifies Better Auth JWTs cryptographically via JWKS, integrates SSLCommerz payment validation, computes revenue analytics via MongoDB aggregation pipelines, and powers the database-grounded **CaterPro Assistant** via Gemini.

## Key Features

- **Better Auth + MongoDB Adapter + Google OAuth + JWT Plugin**: Email/password and Google OAuth authentication backed by MongoDB with asymmetric JWKS token issuance (`/api/auth/token`, `/api/auth/jwks`).
- **Cryptographic JWT Verification (`jose`)**: `requireAuth` validates JWT headers, `alg`, `kid`, signature, `exp`, `iss`, and `aud` against Better Auth's JWKS keys and resolves live user roles/status from MongoDB.
- **Role-Based Access Control (RBAC) & Ownership**: Strict separation of `customer`, `manager` (must hold an `Approved` and `activeStatus: true` `ManagerProfile`), and `admin` roles.
- **Dynamic Package Discovery**: Server-side search, category slug/ID filtering, min/max price filtering, sorting (`price_asc`, `price_desc`, `rating`, `newest`), and pagination.
- **Booking State Machine & Snapshots**: Server-calculated `totalBookingAmount = pricePerPerson * guestCount`, embedded menu/price snapshot, pending-only customer cancellation, admin approval/rejection, atomic manager/date conflict protection, and strict stage progression (`Approved -> Preparation -> In Progress -> Completed`).
- **SSLCommerz Pay-After-Completion Payment Verification**: Prevents advance/duplicate payments, creates unique transaction IDs using authoritative database totals, verifies callbacks against SSLCommerz Order Validation API, and persists transaction history.
- **MongoDB Aggregation Analytics**: Dedicated manager and admin KPI, monthly verified revenue, status distribution, and top-package pipelines.
- **CaterPro Assistant (Gemini API Free Tier)**: Server-only `@google/genai` (`GEMINI_MODEL`, defaulting to `gemini-3.5-flash-lite`) integration grounded in live published MongoDB packages with token caps, per-user rate limiting, HTTP 429 fallback handling, and strict server-side package ID filtering.
- **In-App Notifications & Cloudinary Uploads**: Persistent event notifications and validated image uploads (`multer` + `cloudinary`).

## Technology Stack & Packages Used

| Package | Purpose |
| :--- | :--- |
| `express` (`^5.3.0`) | HTTP server & modular REST router |
| `mongoose` (`^9.13.6`) & `mongodb` (`^7.10.1`) | ODM schemas, aggregation pipelines, and native MongoDB adapter |
| `better-auth` & `@better-auth/mongo-adapter` (`^1.7.30`) | Auth flows, Google OAuth, sessions, and JWT/JWKS plugin |
| `jose` (`^6.3.1`) | Cryptographic asymmetric JWT verification (`jwtVerify`, `createLocalJWKSet`) |
| `zod` (`^4.6.7`) | Startup environment validation & request body/query/params validation |
| `@google/genai` (`^3.10.0`) | Server-side Gemini 3.8 Flash Interactions API |
| `cloudinary` & `multer` | Validated server-side image uploads |
| `helmet`, `cors`, `morgan`, `express-rate-limit` | Security headers, exact-origin CORS, logging, and rate limiting |
| `vitest`, `supertest`, `mongodb-memory-server` | Automated end-to-end API & security integration testing |

## Installation

```bash
git clone https://github.com/bdshroud/caterpro-server.git
cd caterpro-server
npm install
cp .env.example .env
```

Fill `.env` with your credentials, then run:

```bash
# Development server (auto-reload)
npm run dev

# Type-check & production build
npm run typecheck
npm run build
npm start

# Run automated integration tests (uses mongodb-memory-server)
npm test
```

## Environment Variables

| Variable | Required | Description |
| :--- | :--- | :--- |
| `PORT` | Yes | Server port (default `5000`) |
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `CLIENT_URL` | Yes | Exact frontend origin (e.g. `https://caterpro.vercel.app`) |
| `TRUSTED_ORIGINS` | Yes (production) | Comma-separated additional frontend origins, including every production frontend URL |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `BETTER_AUTH_SECRET` | Yes | Cryptographic secret (minimum 32 characters) |
| `BETTER_AUTH_URL` | Yes | Public URL of this server (e.g. `https://caterpro-api.onrender.com`) |
| `AUTH_COOKIE_SAME_SITE` | Optional | `none` for cross-site HTTPS frontend/API, or `lax` for same-origin proxy setups (default `none` in production) |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth 2.0 Client ID |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth 2.0 Client Secret |
| `GEMINI_API_KEY` | Yes (for AI) | Google Gemini API key (server-side only) |
| `GEMINI_MODEL` | Optional | Free Tier Gemini model ID (default `gemini-3.5-flash-lite`; never auto-switches to paid models) |
| `GEMINI_MAX_OUTPUT_TOKENS` | Optional | Output token cap per assistant reply (`64–1024`, default `450`) |
| `GEMINI_RATE_LIMIT_PER_MIN` | Optional | Per-user/IP requests per minute cap (`1–60`, default `6`) |
| `GEMINI_RATE_LIMIT_PER_DAY` | Optional | Per-user/IP requests per day cap (`1–500`, default `40`) |
| `SSL_STORE_ID` | Yes (for Payments) | SSLCommerz Store ID (Sandbox or Live) |
| `SSL_STORE_PASSWORD` | Yes (for Payments) | SSLCommerz Store Password |
| `SSL_IS_SANDBOX` | Yes | `true` for SSLCommerz sandbox, `false` for live |
| `CLOUDINARY_CLOUD_NAME` | Optional | Cloudinary cloud name for image uploads |
| `CLOUDINARY_API_KEY` | Optional | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Optional | Cloudinary API secret |
| `ADMIN_EMAIL` | Recommended | Bootstrap administrator email |
| `ADMIN_PASSWORD` | Recommended | Bootstrap administrator password (never commit or hardcode) |
| `ADMIN_NAME` | Optional | Display name for bootstrapped admin |

## Authentication & JWT Verification Architecture

1. Better Auth is mounted at `/api/auth/*splat` via `toNodeHandler(getAuth())` before `express.json()`.
2. Public registration (`POST /api/auth/sign-up/email`) and Google OAuth (`GET /api/auth/callback/google`) enforce `role: "customer"` and `accountStatus: "Active"` via `input: false` and `databaseHooks.user.create.before`, preventing role self-escalation.
3. The Better Auth `jwt()` plugin signs short-lived asymmetric tokens (`15m`) and publishes public keys at `GET /api/auth/jwks`.
4. The frontend acquires tokens via `/api/auth/token` and passes `Authorization: Bearer <token>`.
5. `requireAuth` validates the `alg` (rejecting `none` and symmetric algorithms), checks `kid` against Better Auth's JWKS keys, cryptographically verifies signature + `exp` + `iss` + `aud` with `jose.jwtVerify`, and loads the **current** user record from MongoDB so role changes and account suspensions apply immediately.

## Admin Bootstrap Procedure

There is **no public admin registration**. Configure `ADMIN_EMAIL` and `ADMIN_PASSWORD` in your server environment variables (never commit real passwords). On startup (or via `npm run seed:admin`), `bootstrapAdmin()` creates the account using Better Auth's password hashing API if absent and assigns `role: "admin"` with `isMasterAdmin: true` directly in MongoDB. The **Master Admin** cannot be demoted or suspended and is the sole role authorized to appoint or demote other `admin` accounts.

To seed demonstration categories, managers, and sample packages in non-production environments:
```bash
DEMO_USER_PASSWORD="YourDemoPassword123" npm run seed
```

## Payment Integration (SSLCommerz)

- **Workflow**: Only `Completed` and unpaid bookings owned by the requesting customer can initiate payment via `POST /api/payments/initiate`.
- **Server-Side Amount**: The backend reads `booking.totalBookingAmount` directly from MongoDB.
- **Verification**: Callback endpoints (`/api/payments/sslcommerz/success` and `/ipn`) query SSLCommerz `validationserverAPI.php` with `val_id`, `store_id`, and `store_passwd`, assert `VALID`/`VALIDATED`, verify `tran_id`, `amount`, and `BDT` currency, and atomically mark `Payment` and `Booking` as `Paid`.
- Register sandbox credentials at https://developer.sslcommerz.com/registration/ and set `SSL_STORE_ID`, `SSL_STORE_PASSWORD`, and `SSL_IS_SANDBOX=true`.

## AI Integration (CaterPro Assistant)

- Uses `@google/genai` exclusively on the server via `POST /api/ai/chat`, defaulting to `gemini-3.5-flash-lite` (configurable via `GEMINI_MODEL`) with zero automatic switching to paid models.
- Enforces compact live catalog context, capped conversation history (4 messages), `max_output_tokens`, `store: false`, `retries: { strategy: "none" }`, per-user/IP minute & daily rate limits, and friendly HTTP 429 quota fallback responses.
- Fetches live published `CateringPackage` records from approved, active managers (plus date-specific confirmed booking conflicts when an ISO date `YYYY-MM-DD` is provided).
- Enforces JSON schema structured output (validated with Zod) and filters/deduplicates returned `recommendedPackageIds` strictly against real MongoDB documents so hallucinated packages or fabricated prices are never returned.

## API Documentation

### Auth (`/api/auth/*`)
- `POST /api/auth/sign-up/email` — Register Customer (`name`, `email`, `password`, `phone`, `image?`)
- `POST /api/auth/sign-in/email` — Login
- `GET /api/auth/sign-in/social` / `GET /api/auth/callback/google` — Google OAuth
- `POST /api/auth/sign-out` — Logout
- `GET /api/auth/get-session` — Session lookup
- `GET /api/auth/token` & `GET /api/auth/jwks` — Better Auth JWT & JWKS endpoints

### Users (`/api/users`)
- `GET /api/users/me` *(Auth)* — Current user + manager profile
- `PATCH /api/users/me` *(Auth)* — Update personal `name`, `phone`, `image`
- `GET /api/users/me/wishlist` *(Auth)* — Get saved wishlist catering packages
- `POST /api/users/me/wishlist/:packageId` *(Auth)* — Toggle package in user wishlist
- `GET /api/users` *(Admin)* — Search/filter users (`search`, `role`, `accountStatus`, `page`, `limit`)
- `GET /api/users/:id` *(Admin)* — Inspect user profile & booking count
- `POST /api/users/admin` *(Master Admin)* — Directly provision or promote an Administrator account (`isMasterAdmin: false`)
- `PATCH /api/users/:id/role` *(Admin; Master Admin required for `admin` governance)* — Update user `role` or `accountStatus` (Master Admin protected from demotion/suspension)

### Managers (`/api/managers`)
- `POST /api/managers/apply` *(Auth)* — Submit Catering Partner application
- `GET /api/managers/me` *(Auth)* — View own manager application/profile
- `PATCH /api/managers/me` *(Active Manager)* — Update business & personal details
- `GET /api/managers` *(Admin)* — List managers with package/booking counts
- `POST /api/managers/admin` *(Admin)* — Directly create or authorize a Catering Manager account
- `GET /api/managers/:id` *(Admin)* — Inspect manager profile, packages & bookings
- `PATCH /api/managers/:id/approval` *(Admin)* — Approve or reject manager application
- `PATCH /api/managers/:id/status` *(Admin)* — Activate or deactivate approved manager

### Categories (`/api/categories`)
- `GET /api/categories` *(Public)* — List active categories with package counts
- `POST /api/categories` *(Admin)* — Create category
- `PATCH /api/categories/:id` *(Admin)* — Update category
- `DELETE /api/categories/:id` *(Admin)* — Delete category (guarded against active packages)

### Packages (`/api/packages`)
- `GET /api/packages` *(Public)* — Search, filter, sort, and paginate (`search`, `category`, `minPrice`, `maxPrice`, `featured`, `sort`, `page`, `limit`)
- `GET /api/packages/:idOrSlug` *(Public)* — Full package details, embedded menu items, manager info, and reviews
- `GET /api/packages/manager/my-packages` *(Active Manager)* — List manager's own packages
- `GET /api/packages/admin/all` *(Admin)* — Search/filter all platform packages
- `POST /api/packages` *(Active Manager)* — Create package with embedded menu items
- `PATCH /api/packages/:id` *(Owning Manager / Admin)* — Update package
- `DELETE /api/packages/:id` *(Owning Manager / Admin)* — Delete or soft-archive if referenced by bookings

### Bookings (`/api/bookings`)
- `POST /api/bookings` *(Customer)* — Create booking (server calculates `totalBookingAmount` and saves snapshot)
- `GET /api/bookings/my-bookings` *(Auth)* — Customer's bookings
- `GET /api/bookings/manager` *(Active Manager)* — Bookings for manager's packages
- `GET /api/bookings` *(Admin)* — Filter all platform bookings (`search`, `managerId`, `bookingStatus`, `paymentStatus`, `dateFrom`, `dateTo`)
- `GET /api/bookings/:id` *(Owner / Manager / Admin)* — Full booking details, payments, and review
- `PATCH /api/bookings/:id/cancel` *(Customer Owner)* — Cancel `Pending` booking only
- `PATCH /api/bookings/:id/decision` *(Admin)* — Approve (`Approved`) or `Rejected`, with review metadata and conflict protection
- `PATCH /api/bookings/:id/assign-manager` *(Admin)* — Assign or change the responsible approved/active manager
- `PATCH /api/bookings/:id/status` *(Assigned Manager)* — Advance `Approved -> Preparation -> In Progress -> Completed`
- `PATCH /api/bookings/:id/admin-moderate` *(Admin)* — Flag issues, save compliance notes, or cancel unpaid fraudulent bookings

### Payments (`/api/payments`)
- `POST /api/payments/initiate` *(Customer Owner)* — Create SSLCommerz session for `Completed` unpaid booking
- `POST/GET /api/payments/sslcommerz/success` — Server-verified success callback
- `POST /api/payments/sslcommerz/ipn` — Server-verified IPN webhook
- `POST/GET /api/payments/sslcommerz/fail` & `/cancel` — Failure & cancel handlers
- `GET /api/payments/my-payments` *(Auth)* — Customer payment history
- `GET /api/payments/manager` *(Active Manager)* — Manager revenue & awaiting-payment bookings
- `GET /api/payments/admin` *(Admin)* — Platform transactions ledger & stats

### Reviews, Notifications, Analytics, AI & Uploads
- `GET /api/reviews/public` & `GET /api/reviews/package/:packageId` *(Public)*
- `POST /api/reviews` *(Customer Owner of Completed + Paid booking)*
- `GET /api/notifications`, `PATCH /api/notifications/read-all`, `PATCH /api/notifications/:id/read` *(Auth)*
- `GET /api/analytics/customer` *(Auth)*, `GET /api/analytics/manager` *(Active Manager)*, `GET /api/analytics/admin` *(Admin)*
- `POST /api/ai/chat` *(Per-user/IP rate-limited)* — Database-grounded Gemini Free Tier assistant
- `POST /api/uploads/image` *(Auth)* — Validated Cloudinary image upload

## Deployment Instructions (Render + MongoDB Atlas)

1. Provision a MongoDB Atlas cluster, allow Render IP access (or `0.0.0.0/0` with strong credentials), and copy `MONGODB_URI`.
2. Deploy `caterpro-server` to Render (Blueprint `render.yaml` included):
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check**: `/health`
3. Set `NODE_ENV=production`, `CLIENT_URL=https://<your-vercel-domain>`, `BETTER_AUTH_URL=https://<your-render-domain>`, and all required secrets.
4. In Google Cloud Console OAuth credentials, register authorized redirect URI: `https://<your-render-domain>/api/auth/callback/google`.

## Repository & Live URLs

- **Live Website URL**: `<ADD_VERCEL_URL_AFTER_DEPLOYMENT>`
- **Server Repository URL**: https://github.com/bdshroud/caterpro-server
- **Client Repository URL**: https://github.com/bdshroud/caterpro-client

## Screenshots

- *Add API health / test output / Swagger / dashboard screenshots after deployment.*
