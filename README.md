# Plenti – Save More. Waste Less.
### Full-Stack Surplus Food Marketplace (MongoDB, Express, React & Node.js)

**Plenti** is a surplus-food marketplace designed to reduce food waste by connecting food businesses (bakeries, cafes, restaurants) with customers looking for quality meals at discounted prices.

---

## 🏗️ Architecture & Tech Stack

- **Database:** MongoDB (via Mongoose schemas with atomic inventory locking)
- **Backend API:** Node.js + Express REST API with JWT authentication, CORS, and role-based permissions (`customer`, `business`, `admin`)
- **Frontend Options:**
  - **React SPA:** Modern Vite + React single-page app located in `/client`
  - **HTML5/JS Client:** Vanilla web portals (`index.html`, `business-dashboard.html`, `admin-dashboard.html`) connected to the same live MongoDB backend via `/assets/js/api.js`

---

## ⚡ Quick Start Guide

### 1. Configure MongoDB Connection String
Open `server/.env` and paste your MongoDB URI (either MongoDB Atlas connection string or local MongoDB):
```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb+srv://<username>:<password>@cluster0.abcde.mongodb.net/plenti_db?retryWrites=true&w=majority
JWT_SECRET=plenti_super_secure_jwt_secret_key_2026_xyz987
JWT_EXPIRE=7d
```

### 2. Seed the Database with Realistic Data
Populate MongoDB with demo accounts (Admin, Merchants, Customers) and surplus food listings:
```bash
npm run seed
```

### 3. Run the Backend Server
Start the Express API server:
```bash
npm run dev
# Server will run at: http://localhost:5000/api
```

### 4. Run the React Client (Optional)
Start the modern React frontend:
```bash
npm run client
# React app will run at: http://localhost:3000
```
Or simply open `index.html`, `business-dashboard.html`, or `admin-dashboard.html` in your browser. They automatically connect to `http://localhost:5000/api`!

---

## 🔑 Seed Test Credentials

| Role | Email | Password |
| :--- | :--- | :--- |
| **Merchant (Artisan Bakery)** | `pierre@artisanbakery.com` | `password123` |
| **Merchant (Green Leaf Cafe)** | `ananya@greenleafcafe.com` | `password123` |
| **Customer** | `rohan@example.com` | `password123` |

---

## 📡 REST API Reference

| Endpoint | Method | Role | Description |
| :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | Public | Service health & status check |
| `/api/auth/register` | `POST` | Public | Register customer or food business |
| `/api/auth/login` | `POST` | Public | Authenticate user & return JWT token |
| `/api/auth/me` | `GET` | Authenticated | Retrieve current user profile |
| `/api/listings` | `GET` | Public | Browse surplus listings (filters: category, search) |
| `/api/listings` | `POST` | Business | Publish new surplus food listing |
| `/api/listings/:id/stock` | `PATCH` | Business | Real-time increment/decrement of stock |
| `/api/orders` | `POST` | Customer | Atomic food reservation booking |
| `/api/orders/store-orders` | `GET` | Business | Merchant incoming orders |
| `/api/orders/:id/status` | `PATCH` | Business/Admin | Transition status (`pending` ➔ `ready` ➔ `completed`) |
| `/api/admin/overview` | `GET` | Admin | Aggregate platform metrics & analytics |
| `/api/admin/businesses/:id/status` | `PATCH` | Admin | Approve or suspend business partners |
| `/api/discovery/services` | `GET` | Public | List registered microservices & health |
| `/api/gateway/health` | `GET` | Public | Aggregated API Gateway & downstream health |

---

## 🧩 Unit 8: Advanced Backend & DevOps Architecture

### Microservices & API Gateway Architecture

```mermaid
flowchart LR
  Client["React SPA / Static HTML Portals"] -->|"HTTP /api/*"| Gateway["API Gateway :5000 (Rate Limit + X-Request-Id)"]
  Gateway -->|"Lookup via Service Discovery"| Registry["Service Registry (/api/discovery/services)"]
  Gateway -->|"/api/auth, /api/businesses"| AuthSvc["Auth & Business Service :5001"]
  Gateway -->|"/api/listings"| ListingSvc["Catalog & Listings Service :5002"]
  Gateway -->|"/api/orders, /api/admin"| OrderSvc["Orders & Admin Service :5003"]
  AuthSvc --> Mongo["MongoDB :27017"]
  ListingSvc --> Mongo
  OrderSvc --> Mongo
  ListingSvc <-->|"Cache-Aside + Invalidation"| Redis["Redis :6379 (with In-Memory Fallback)"]
  OrderSvc <--> Redis
```

- **Monolith Mode (Default):** `npm run dev` or `npm start` runs the Express monolith on port `5000` (with root `index.html` served via Vite on port `5173`).
- **Microservices + Gateway Mode:** `npm run dev:microservices` launches `auth-service` (`:5001`), `listing-service` (`:5002`), `order-service` (`:5003`), and `gateway/gateway.js` (`:5000`) with heartbeat-based Service Discovery.

---

### Redis Cache-Aside Strategy & Verification

- Configured in `server/config/redis.js` and `server/middleware/cache.js`.
- **Cached Endpoints:**
  - `GET /api/listings` (keyed by `category`, `search`, `status`, `businessId`, TTL `60s`)
  - `GET /api/listings/:id` (TTL `60s`)
  - `GET /api/admin/overview` (TTL `30s`, after admin authentication & authorization)
- **Automatic Cache Invalidation:** Listing mutations (`POST`, `PUT`, `DELETE`, `PATCH /stock`), order mutations (`POST /orders`, `PATCH /:id/status`, `POST /verify-code`), and admin status updates automatically purge affected keys.
- **Verification Header:** Every cached endpoint returns `X-Cache: MISS` on the initial database read and `X-Cache: HIT` on subsequent cached reads. If Redis is not running locally, Plenti automatically falls back to an in-memory TTL Map cache without crashing.

---

### Structured Logging (Winston + Morgan)

- Configured in `server/config/logger.js` and `server/middleware/requestLogger.js`.
- Every HTTP request receives an `X-Request-Id` response header and logs via Morgan piped into Winston:
```json
{
  "timestamp": "2026-12-15T17:30:00.000Z",
  "level": "info",
  "message": "GET /api/listings 200 1042 - 14.21 ms [requestId=...]",
  "service": "plenti-api",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "meta": { "type": "http" }
}
```
- Persisted to `logs/combined.log` and `logs/error.log` (git-ignored).

---

### Docker & Containerization

Run the full containerized stack (**MongoDB 7 + Redis 7 + Auth/Listing/Order Microservices + API Gateway + Nginx React Frontend**):
```bash
npm run docker:up
# or: docker compose up --build
```
- Frontend (Nginx SPA): `http://localhost:3000`
- API Gateway: `http://localhost:5000/api/gateway/health`
- Stop containers: `npm run docker:down`

---

### CI/CD & Cloud Deployment

- **GitHub Actions (`.github/workflows/ci-cd.yml`):** Automatically runs backend syntax checks + `npm test` (with MongoDB & Redis service containers), builds the React Vite bundle (`npm --prefix client run build`), validates `docker compose config` & Docker images, and triggers a Render deploy hook on `main`.
- **Cloud Deployment (`render.yaml` & `client/vercel.json`):** Maps Web Service (`plenti-api`), Static Site (`plenti-client`), MongoDB Atlas (`MONGO_URI`), and managed Redis (`REDIS_URL`).
