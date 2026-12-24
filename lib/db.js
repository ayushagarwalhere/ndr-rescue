// One small query() over Postgres. Production uses DATABASE_URL; local runs and tests use PGlite,
// which is real Postgres compiled to run in-process, so the SQL is identical.
// It runs on every cold start. To add a column to a live database, add a line at the end:
//   alter table conversations add column if not exists ...
// The lock makes servers that start together take turns. Without it their "alter table" lines can block each other.
const SCHEMA = `
select pg_advisory_xact_lock(20261227);
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  source text not null,                 -- pilot | demo | eval
  tenant text not null,                 -- hash of the TMS key
  tms_key text not null,                -- never returned by any endpoint
  awb text not null,
  brand text, reason text, lang text not null default 'en',
  state text not null default 'new',    -- new | open | confirming | done | closed | opted_out
  outcome text,                         -- reattempt | address | prepaid | rto | opt_out
  needs_human text,                     -- why the desk should look, or null
  owner text,                           -- desk member who took over, or null
  ndr jsonb not null,
  tms jsonb not null default '{}',      -- last shipment state the TMS told us
  draft jsonb not null default '{}',    -- what the customer asked for and has not confirmed yet
  unclear int not null default 0,
  contacted_at timestamptz, replied_at timestamptz, last_in_at timestamptz, last_out_at timestamptz,
  reminded_at timestamptz, resolved_at timestamptz,
  tokens_in int not null default 0, tokens_out int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
-- A shipment can have only one live conversation, whichever of poll, webhook or API got there first.
create unique index if not exists one_live on conversations (tenant, awb) where state in ('new','open','confirming');
create index if not exists by_awb on conversations (tenant, awb);
create index if not exists by_ndr on conversations (tenant, (ndr->>'ndr_id'));
create index if not exists by_state on conversations (state, last_out_at);
create table if not exists messages (
  id bigserial primary key, conv uuid not null references conversations(id),
  who text not null, body text not null, at timestamptz not null default now());
create index if not exists messages_conv on messages (conv, id);
create table if not exists events (
  id bigserial primary key, conv uuid not null references conversations(id),
  kind text not null, detail jsonb not null default '{}', at timestamptz not null default now());
create index if not exists events_conv on events (conv, id);
-- Outbox: the row is saved before the TMS is called, and its id is the Idempotency-Key.
create table if not exists writes (
  id uuid primary key default gen_random_uuid(), seq bigserial,
  conv uuid not null references conversations(id),
  action text not null, payload jsonb not null,
  status text not null default 'pending',   -- pending | done | failed | superseded
  tries int not null default 0, error text, actor text not null default 'agent',
  created_at timestamptz not null default now(), done_at timestamptz);
create index if not exists writes_pending on writes (status, seq);
alter table conversations add column if not exists contact_tries int not null default 0;
create table if not exists opt_outs (phone_hash text primary key, at timestamptz default now());
create table if not exists rate (key text primary key, tat timestamptz not null);
create table if not exists hits (key text primary key, n int not null, at timestamptz not null default now());
create table if not exists settings (key text primary key, value jsonb not null);
`;

let ready;
async function connect() {
  let run, exec;
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    pool.on('error', () => {}); // an idle connection dropped by the server is replaced on the next query
    run = (sql, args) => pool.query(sql, args);
    exec = (sql) => pool.query(sql);
  } else {
    if (process.env.VERCEL) throw new Error('DATABASE_URL is required in production');
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(process.env.NODE_TEST_CONTEXT || process.env.DB_MEMORY ? undefined : '.data');
    run = (sql, args) => lite.query(sql, args);
    exec = (sql) => lite.exec(sql);
  }
  await exec(SCHEMA);
  return run;
}
export async function query(sql, args = []) {
  ready ??= connect().catch((e) => { ready = undefined; throw e; });
  return (await (await ready)(sql, args)).rows;
}
export const one = async (sql, args) => (await query(sql, args))[0];

export const getSetting = async (key, fallback) => (await one('select value from settings where key=$1', [key]))?.value ?? fallback;
export const setSetting = (key, value) =>
  query('insert into settings values ($1,$2::jsonb) on conflict (key) do update set value=excluded.value', [key, JSON.stringify(value)]);

// Update named columns of a conversation, and keep the in-memory copy in step.
export async function save(conv, fields) {
  const keys = Object.keys(fields);
  const val = (k) => (['draft', 'tms', 'ndr'].includes(k) ? JSON.stringify(fields[k]) : fields[k]);
  await query(`update conversations set ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} where id=$1`, [conv.id, ...keys.map(val)]);
  Object.assign(conv, fields);
}
// Counts calls per key in a fixed window. Returns false once there are too many. add=0 only looks.
export async function allow(key, max, seconds, add = 1) {
  const bucket = `${key}:${Math.floor(Date.now() / 1000 / seconds)}`;
  return (await one('insert into hits (key,n) values ($1,$2) on conflict (key) do update set n=hits.n+$2 returning n', [bucket, add])).n < max + add;
}
export const event = (conv, kind, detail = {}) =>
  query('insert into events (conv,kind,detail) values ($1,$2,$3::jsonb)', [conv.id, kind, JSON.stringify(detail)]);
