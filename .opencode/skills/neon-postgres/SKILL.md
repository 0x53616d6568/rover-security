---
name: neon-postgres
description: >-
  Guides and best practices for working with Lakebase Postgres on Neon:
  connections, pooled vs direct, schema migrations, branching (including
  schema-only, reset-from-parent, and branch-per-PR workflows), autoscaling,
  scale-to-zero, instant restore, read replicas, IP allow lists, logical
  replication, egress optimization, and Lakebase Search. Use when the work is
  an existing DATABASE_URL, SQL, schema, inspect, or search. New backends, Auth,
  files, Functions, and LLM calls go to the parent `neon` skill. Live queries,
  reactive UIs, and realtime data go to `neon-realtime`. Also use for
  "@neondatabase/serverless", "@neon/neon-js", "neon inspect db", "neon
  postgres computes", "Neon branch", "schema-only branch", "reset branch",
  "branch per PR", high database bills, network transfer or egress, Free plan
  limits or a compute suspended over quota (SQLSTATE 53000, HTTP 402), SELECT *
  optimization, query overfetching, "semantic search", "vector search",
  "full-text search", "BM25", or "hybrid search".
metadata:
  parent: neon
  source: https://github.com/neondatabase/agent-skills/tree/main/skills/neon-postgres
---

# Lakebase Postgres

Lakebase Postgres is the database at the core of Neon. It is fully compatible with Postgres and works with any language, framework, or ORM that supports Postgres.

Login, users, sessions, and `@neon/auth` belong in `neon-auth`. Live queries, reactive UIs, and realtime data belong in `neon-realtime`.

**FIRST**: Use the parent `neon` skill for a Neon overview and setup.

## Setup Flow

### 1. Select the organization and project

If a `DATABASE_URL` is already supplied or a `.neon` file points at a project, use it. Do not create a second project for schema work.

### 2. Get the connection string

Use the supplied `DATABASE_URL`, `neon env pull`, or the MCP server. Store it in `.env` as `DATABASE_URL`. Read the file first before modifying it, to avoid overwriting existing values.

#### Pooled vs direct

| Use case | Connection type |
| --- | --- |
| Web applications, serverless functions | Pooled (-pooler) |
| Schema migrations | Direct |
| pg_dump / pg_restore | Direct |
| Logical replication | Direct |
| Long-running analytics with temp tables | Direct |
| Admin tasks needing SET or session state | Direct |
| LISTEN / NOTIFY | Direct |

### 3. Pick the connection method and driver

Preserve the existing ORM and driver. For new TypeScript schema work with no established choice, Drizzle is a suggestion: https://neon.com/docs/guides/drizzle.md. See https://neon.com/docs/connect/choose-connection.md.

Driver notes:

- On Vercel, use `node-postgres` (`npm install pg`) with Vercel Fluid compute and `import { attachDatabasePool } from "@vercel/functions";`
- On Cloudflare, use `node-postgres` with Cloudflare Hyperdrive.
- On Neon Functions, use `node-postgres` (long-running; reuse the pool).
- Use `@neondatabase/serverless` for serverless and edge environments such as Netlify.

### 4. Set up the schema

Manage schemas and migrations as code. Avoid ad hoc migrations. Test a migration on a branch of production against production-like data before applying it to production. Use a **direct (non-pooled)** connection string for migrations.

## Branching

Branches are instant, copy-on-write clones. Each branch has its own compute endpoint. Use `neon checkout <name> --create` and `neon diff`.

## Migrations

Use the direct connection (`DATABASE_URL_UNPOOLED`, no `-pooler` suffix) for migrations. Pooled PgBouncer transaction mode does not support session state and can fail with confusing errors such as `prepared statement "s0" already exists` or `SET search_path` not persisting.

## Egress Optimization

Audit all five patterns before editing code: unused columns, missing pagination, repeated static reads, application-side aggregation, and JOIN duplication. Do not stop after fixing `SELECT *`.

## Free Plan Limits

Running out of CU-hours or public network transfer suspends compute until the next billing period or upgrade. Postgres connections fail with SQLSTATE 53000; HTTP queries from the serverless driver return 402. No data is deleted. A fast temporary恢复 is Billing > Change plan to Launch then back to Free. Fix query egress issues before relying on that.

## Troubleshooting and Neon-Specific Performance

Prefer read-only diagnostics: `neon inspect db <check>` (CLI) or `inspect_database` (MCP). Pick the check by symptom: `table-sizes`, `index-sizes`, `unused-indexes`, `seq-scans`, `long-running-queries`, `locks`, `outliers`, `calls`, `lfc-hit-rate`, `working-set`, `vacuum-stats`, `bloat`, `replication-slots`, `subscriptions`.

`outliers` and `calls` need `pg_stat_statements`; `lfc-hit-rate` and `working-set` need the `neon` extension. Ask before running `CREATE EXTENSION`.

For safe read-only query plans with Neon cache metrics:

```sql
EXPLAIN (ANALYZE, BUFFERS, PREFETCH, FILECACHE)
SELECT ...;
```

Only run `ANALYZE` when execution is safe (never autonomously for mutating SQL).

## Computes

`neon postgres computes list|get|update|restart|start|suspend` with `--branch`. `update` needs at least one of `--cu`, `--suspend-timeout`, `--name`, `--disabled`.

## Autoscaling

`neon postgres computes update <id> --cu 0.25-2`. Link: https://neon.com/docs/introduction/autoscaling.md

## Scale to Zero

Idle computes suspend after a default of 5 minutes; first query after suspension has a cold-start penalty. Storage stays active. Free cannot change the timeout; Launch can enable/disable; Scale can set 60-604800 seconds. Keep hot reads off Postgres (e.g. cache in Upstash Redis).

## Instant Restore

Create branches from historical points-in-time; Time Travel queries for historical inspection.

## Read Replicas

Read-only compute endpoints sharing the same storage. Good for analytics/reporting/read-heavy APIs.

## Connection Pooling

Neon pooling uses PgBouncer. Add `-pooler` to endpoint hostnames. Important in serverless/bursty concurrency.

## IP Allow Lists

Restrict database access by trusted IPs/CIDRs. Link: https://neon.com/docs/introduction/ip-allow.md

## Logical Replication

Native CDC pipelines. Link: https://neon.com/docs/guides/logical-replication-guide.md

## Lakebase Search

Semantic, full-text (BM25), and hybrid search. See the reference docs linked from the upstream skill.

## Gotchas

### Pooled vs direct connections

`neon env pull` writes pooled `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED`. Use pooled for app query traffic; direct for migrations, dumps, replication, LISTEN/NOTIFY, and SET/session state. Running migrations over pooled connections fails in confusing ways.
