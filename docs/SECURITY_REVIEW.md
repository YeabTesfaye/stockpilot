# Security review: tenant isolation

Date: 30 December 2026. This is a review of my own demo project, by me, with the
help of an AI coding tool. It is not an outside audit.

## Summary

StockPilot stores several companies ("tenants") in one database. The README said
that Postgres row-level security kept them apart, and an older document said this
had been verified. It had not. Tested as a normal database user, one company could
read, change and delete another company's data.

| Test, run as company A against company B's data | Before, no policies | Before, old policies applied by hand | After |
|---|---|---|---|
| Direct SQL, 117 attempts on 18 tables | 117 got through | 75 got through | **0** |
| Real API, 73 requests | 53 leaked | 26 leaked | **0** |
| Real API, 45 requests at once | not run | 17 leaked, 33 failed | **0** leaked, 0 failed |

The unedited output is in [evidence/before](evidence/before) and
[evidence/after](evidence/after).

## What the README claimed

1. Every tenant-owned table is protected by row-level security (RLS).
2. The app connects as a plain role that cannot bypass it.
3. Every query runs inside `withTenant()`, which sets the current company.
4. The week 4 security sweep verified that guessing another company's ID returns
   nothing.

## What was wrong

| # | Finding | Effect |
|---|---|---|
| 1 | `prisma/policies.sql` had policies for ten tables but never turned RLS on for them. `tenants` had no policy at all. The seven tables with RLS on did not check that a new row's links stay inside the company. | Postgres ignores a policy until RLS is enabled, so 11 of 18 tables were open. |
| 2 | Nothing applied `policies.sql`: no migration, no script, no CI step. Applied by hand, it also stopped with an error, because one policy used a column that does not exist. | A new database had no protection. |
| 3 | `withTenant()` built the statement `SET LOCAL ... = $1` but never sent it. Postgres would have refused it, because `SET` takes no parameters. | The current company was never set, and nothing reported it. |
| 4 | Queries inside `withTenant()` used the global database client. | Even a correct setting would have been on another connection. |
| 5 | `POST /api/stock-movements` used its own connection pool and passed the company's ID where the setting's name belongs. | The route could not work. |
| 6 | Login called `get_user_role_bindings()`, which nothing in the repo created. | Login failed with HTTP 500 on a new database. |
| 7 | CI connected as a superuser, and superusers skip RLS. On Neon the owner role has BYPASSRLS, with the same effect. | No test could have found any of this. |
| 8 | Some tests printed a failure but still exited as passed. | Green output meant little. |

I found three more problems on the way:

- A debug route, `/api/dashboard/cookie-debug`, sent the session token back in its
  answer. Removed.
- The login route logged part of the password and of the password hash. Removed.
- With 45 requests at once, the old code used up the connection pool and requests
  failed, because each request held one connection while waiting for a second.

## How I proved it

I created a database role called `app` with plain SQL: no superuser, no BYPASSRLS,
not a member of `neon_superuser`, and owner of nothing. Then, on Neon through its
pooled connection:

- **Direct SQL.** As company A, try to read, insert, update and delete company B's
  rows in every tenant table, and to read with no company set.
- **Real API.** Log in as two users from different companies and send 73 requests.
  A request counts as a leak when the answer contains the other company's data, or
  when a row changed that should not have.

Two things to know about the "before" runs:

- The repo had no grants, so `app` got ordinary table access for the test
  ([app-grants.sql](evidence/before/app-grants.sql)).
- Login was broken, so the API could not be tested as shipped
  ([result](evidence/before/2-api-login-as-shipped-neon.txt)). For the later runs I
  added the missing function and column by hand
  ([login-shim.sql](evidence/before/login-shim.sql)).

## The fix

- **Setting the company.** `withTenant()` opens a transaction, runs
  `set_config('app.current_tenant_id', $1, true)`, and sends every query of the
  request, raw SQL included, through that same transaction. The setting ends with
  the transaction, so a pooled connection does not carry it to the next request.
  With no company set, tenant tables return no rows.
- **Policies.** All 18 tenant tables have RLS enabled and forced, with one policy
  that covers reading, inserting, updating and deleting. Tables without a
  `tenant_id` column check their parent row. Foreign keys ignore RLS, so the
  policies also check that a new row does not point at another company's row.
- **Grants.** `app` gets only what the code uses. It cannot rewrite the stock
  ledger or the audit log. A new table gives `app` nothing until somebody grants it.
- **Login.** `get_user_role_bindings()` is the one function that looks past RLS,
  because at login the company is not known yet. It returns company ID, company
  name and role for one user. Its search path is fixed and, apart from its owner,
  only `app` may run it.
- **Migrations.** All of this is in `prisma/security` and `pnpm run db:migrate`
  applies it every time. No password is in there.
- **CI.** The tests connect as `app`. One reads the Postgres catalog and fails if a
  tenant table has no forced RLS or no policy, or if `app` could bypass it. That
  check is itself tested by breaking the rules on purpose.

## Retest

| Check | Neon, pooled | CI Postgres |
|---|---|---|
| Direct SQL, 117 attempts | [0 got through](evidence/after/1-sql-neon.txt) | [0 got through](evidence/after/1-sql-ci.txt) |
| Policies alone, with every table right granted | [0 got through](evidence/after/2-sql-policies-alone-neon.txt) (*) | [0 got through](evidence/after/2-sql-policies-alone-ci.txt) |
| API, 73 requests | [0 leaked](evidence/after/3-api-neon.txt) | [0 leaked](evidence/after/3-api-ci.txt) |
| API, 45 at once | [0 leaked](evidence/after/4-api-45-parallel-neon.txt) | [0 leaked](evidence/after/4-api-45-parallel-ci.txt) |
| Test suite | [passed](evidence/after/5-isolation-tests-neon.txt) | [passed](evidence/after/5-isolation-tests-ci.txt) |

(*) This one runs over the owner's direct connection and switches to `app` inside a
transaction that is rolled back, because only the owner can hand out the extra
rights.

To repeat it: `pnpm run test:isolation`, and `pnpm run test:api` with the app and
the worker running.

## Remaining limits

- **`users` and `sessions` are shared between companies.** One person can belong to
  several, so these tables have no RLS and `app` can read them, password hashes and
  session token hashes included. The API returns only the logged-in user, and to
  owners the members of their own company. A SQL injection bug would get further.
- **`get_user_role_bindings()` trusts its caller.** Code running as `app` can ask
  for any user ID.
- **The database trusts the app to name the right company.** RLS stops a query that
  forgets the filter. It does not stop code that sets the wrong company on purpose.
- **The owner can see everything.** `neondb_owner` bypasses RLS. Its password
  belongs with migrations only, never with the running app.
- **Small signals can still leak.** IDs and email addresses are unique across all
  companies, so an insert that fails can reveal that a value exists. Signup tells
  you when an email address is taken.
- **Worker jobs are trusted.** Anyone who can write to Redis can queue a job for any
  company. The only job the app queues checks that the user belongs to the company.
  The other three job types do not, and nothing queues them today.
- **Not covered:** login rate limiting, password reset, two-factor login,
  and denial of service.
- **Some developer tool packages have known vulnerabilities.** On 2026-12-30
  `pnpm audit --prod` listed 147 problems, 5 of them critical, including three in
  Next.js. After the updates it lists 38, none critical. All 38 are in packages
  that only the Prisma command line tool brings in, mostly `tar`. The web app does
  not load them, but they are in the Docker image, which also runs migrations.
