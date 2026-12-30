# StockPilot

Inventory and production planning for small manufacturers. StockPilot answers
four questions from live stock data: what can we build, what are we short of,
what should we buy, and which production orders are at risk. Every answer is
plain arithmetic. There is no AI in it.

This is my own demo project, not client work. The two companies in it are made
up.

![Dashboard](docs/screenshots/dashboard.png)

## What to look at first

- **[docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)**: this README used to say
  that the database keeps companies apart. I tested that claim and it was false:
  one company could read and change another's data. The review shows the proof,
  the fix and the retest.
- **[prisma/security](prisma/security)**: role, grants, functions and row-level
  security policies.
- **[tests/isolation](tests/isolation)**: the tests that attack every tenant
  table and the API as another company. CI runs them on every pull request.

## Features

- Accounts for several companies (tenants), with five roles: Owner, Production
  Manager, Purchasing, Warehouse Staff and Viewer
- Dashboard: materials, production orders at risk, machine capacity, stockouts,
  late orders and alerts
- Versioned bills of materials and "max buildable units", with the material that
  limits the number
- Sales orders broken down into the materials they need, with shortages marked
- Purchase recommendations and supplier ranking: `1 / (unit price × lead time)`
- Reorder points and a 7-day moving average demand forecast
- A production schedule per machine, earliest due date first. Orders without
  enough material are left out
- A stock movement ledger the app can add to but not rewrite, manual adjustments
  that are safe to retry, warehouse transfers and reservations
- An audit log of stock changes, health and readiness endpoints, structured logs
- Low-stock alerts, created by a background worker

## Screenshots

All taken from the running app with the demo data.

| Max buildable: 420 chairs, limited by backrests | Sales order with a shortage |
|---|---|
| ![Max buildable units](docs/screenshots/max-buildable.png) | ![Sales order shortage](docs/screenshots/sales-order-shortage.png) |

![Supplier ranking](docs/screenshots/supplier-ranking.png)

## How it works

```
Browser
   |
Next.js: pages and API routes
   |   1. session cookie -> user, company, role
   |   2. can(): is this role allowed to do this?
   |   3. withTenant(): one transaction that knows the company
   |
PostgreSQL, connected as the restricted role "app"
   |   row-level security on all 18 tenant tables
   |
Redis + BullMQ -> worker (also role "app") -> low-stock alerts
```

- **Tenant isolation.** `withTenant()` opens a transaction, sets the company with
  `set_config('app.current_tenant_id', $1, true)`, and runs every query of the
  request on that same transaction. The setting ends with the transaction, so it
  is safe behind a connection pooler. With no company set, tenant tables return
  no rows.
- **Two database logins.** Migrations and the seed use the owner
  (`ADMIN_DATABASE_URL`). The app, the worker and the tests use `app`
  (`DATABASE_URL`): no superuser, no BYPASSRLS, owns nothing, and has only the
  grants the code needs.
- **Permissions.** API routes check `can()` with the matrix in
  `server/rabc/permissions.ts`. Notifications need only a login, because users
  see only their own.
- **Stock.** On-hand stock changes only through `recordMovement()` in
  `server/inventory/`. It locks the material row with `FOR NO KEY UPDATE`, so two
  people cannot spend the same stock.
- **Worker.** After a stock change the app queues a `rules_evaluation` job, which
  creates the low-stock alerts. The worker can also process forecast, reorder
  point and recommendation jobs, but nothing queues those today: the screens
  calculate them on demand. Without Redis the app works, but no alerts are made.

## Run it locally

You need Node 22, pnpm 11 and Docker.

```bash
docker compose up -d --wait     # Postgres and Redis
cp .env.example .env            # the local values are already filled in
pnpm install
pnpm run db:app-role            # creates the app role, writes DATABASE_URL to .env
pnpm run db:migrate             # tables, then grants, functions and policies
pnpm run db:seed                # demo data
pnpm run dev                    # http://localhost:3000
pnpm run worker                 # in a second terminal
```

Log in with password `stockpilot-seed`:

| Email | Company | Role |
|---|---|---|
| `ada@acme.test` | Acme Manufacturing | Owner |
| `grace@acme.test` | Acme Manufacturing | Warehouse Staff |
| `alan@beta.test` | Beta Plastics | Owner |
| `katherine@beta.test` | Beta Plastics | Viewer |
| `sam@example.test` | both | Owner at Acme, Viewer at Beta |

These accounts are for demos only. Do not seed a database that holds real data:
the seed replaces both demo companies.

### A short tour

1. `/dashboard`: two production orders are at risk. One is late, and one needs
   more steel frames than there are.
2. `/products`, then Executive Chair, then Max buildable: 420, limited by
   backrests.
3. `/sales-orders`, then the order for 500 chairs: 80 backrests short.
4. `/purchasing/recommendations`, then Compare suppliers on Wheels. The cheapest
   supplier comes last because it takes 30 days.
5. `/inventory/materials`, open a material, then Reserve, in two browser tabs. If
   the two requests together ask for more than there is, the second one is
   refused.

## Neon setup

1. Create a Neon project with an empty database.
2. In `.env`, set `ADMIN_DATABASE_URL` to the **direct** connection string of
   `neondb_owner`, `NEON_POOLED_URL` to the **pooled** one, and `REDIS_URL`.
3. Run `pnpm run db:app-role`, `pnpm run db:migrate` and `pnpm run db:seed`.

`db:app-role` creates the role with plain SQL. That matters: roles made in the
Neon console, API or CLI join `neon_superuser`, which can bypass row-level
security. The script stops if `app` has any such right. It writes the pooled
connection string for `app` to `.env` and never prints it. Running it again sets a
new password.

Never use `neondb_owner` for the app. It has BYPASSRLS, so the policies do not
apply to it. In production, give the web app and the worker only `DATABASE_URL`
and `REDIS_URL`.

## Tests

```bash
pnpm run test:unit          # no database needed
pnpm run test:isolation     # every tenant table as another company, tenant context, catalog
pnpm run test:concurrency   # reservations, retries, transfers
pnpm run test:api           # needs demo data, a running app and the worker
```

- The isolation tests connect as `app` and try to read, insert, update and delete
  another company's rows in every tenant table.
- One test reads the Postgres catalog. It fails if a tenant table lacks forced
  row-level security or a policy, or if `app` could bypass it.
- `test:api` logs in as two users from different companies and sends 73 requests,
  most of them aimed at the other company's data.
- CI runs all of this on its own Postgres, with no Neon secrets, then builds the
  Docker image and logs in to it.

Saved results are in [docs/evidence](docs/evidence).

Two measuring scripts, neither with a pass mark: `node scripts/load-test.js`
(needs `TEST_SESSION_COOKIE`) and `pnpm exec tsx scripts/benchmark-inventory-query.ts`.

## Docker image

The same image runs the web app, the worker and the migrations.

```bash
docker build -t stockpilot .
docker run -p 3000:3000 -e DATABASE_URL -e REDIS_URL stockpilot
docker run -e DATABASE_URL -e REDIS_URL stockpilot node --import tsx jobs/worker.ts
docker run -e ADMIN_DATABASE_URL stockpilot node --import tsx scripts/migrate.ts
```

`db:migrate` is safe to repeat. When there is a schema change, the app loses
access to the database until the migration and the policies are both in place, so
expect a short interruption.

## Known limits

- `users` and `sessions` are shared between companies and have no row-level
  security. SECURITY_REVIEW.md explains this and the other remaining limits.
- A user in several companies always works in the one they joined first. There is
  no switcher.
- Purchase orders exist as tables only. There is no screen for them.
- Bills of materials have one level: no sub-assemblies.
- The schedule does not check daily machine capacity, and it does not take
  material used by an earlier order away from a later one.
- Completing a production order does not change stock.
- The audit log covers stock changes, not edits to products, suppliers or orders.
- Creating the same sales order twice makes two orders.
- Pages run several small queries one after another, so the distance between the
  app and the database matters. Keep them in the same region.

## Built with

TypeScript, Next.js 16, React 19, PostgreSQL 16, Prisma 8 (release candidate),
Redis 7, BullMQ, Tailwind CSS 4 and Radix UI.

## License

[MIT](LICENSE)
