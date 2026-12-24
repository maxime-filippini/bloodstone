-- Runs, their steps and the attempts at each step. docs/RUNS.md explains the rules.
-- Times are UTC instants as text, which sort in time order.

create table runs (
  id text primary key,
  sequence integer not null,
  trigger_kind text not null check (trigger_kind in ('scheduled', 'manual', 'replay')),
  scheduled_at text,
  replay_of text,
  -- A digest of what the caller asked for. It exposes a key that is used for two requests.
  request text not null,
  status text not null check (status in ('queued', 'running', 'complete', 'partial', 'failed')),
  created_at text not null,
  started_at text,
  finished_at text,
  as_of text,
  plan_digest text,
  failure_kind text check (failure_kind in ('data', 'system')),
  failure_reason text,
  manifest_key text,
  manifest_digest text,
  manifest_bytes integer,
  portfolios integer,
  failed_portfolios integer,
  series integer,
  failed_series integer,
  rejected_rows integer
) strict;

create index runs_by_sequence on runs (sequence);

create table run_steps (
  -- A digest of the plan, engine, step, subject and inputs.
  id text primary key,
  run text not null references runs (id),
  step text not null check (step in ('acquire', 'canonicalize', 'compute')),
  subject text not null,
  status text not null check (status in ('running', 'accepted', 'failed')),
  started_at text not null,
  finished_at text,
  -- The attempt that won. It is written once.
  attempt text,
  failure_kind text check (failure_kind in ('data', 'system')),
  failure_reason text,
  unique (run, step, subject)
) strict;

create table run_attempts (
  id text primary key,
  step_id text not null references run_steps (id),
  number integer not null,
  status text not null check (status in ('running', 'accepted', 'superseded', 'failed')),
  started_at text not null,
  finished_at text,
  -- An AttemptOutput contract as JSON, for the attempt that won.
  output text,
  failure_kind text check (failure_kind in ('data', 'system')),
  failure_reason text,
  unique (step_id, number)
) strict;
