-- The catalog. packages/catalog holds the rules; the constraints here are the second line.
-- Quantities and money are decimal text, exactly as registered. STRICT keeps SQLite from
-- turning them into numbers.

-- One row. A change sets `revision` to null when it is not the one its author read, which fails
-- the whole batch.
create table catalog_revision (
  id integer primary key check (id = 1),
  revision integer not null
) strict;
insert into catalog_revision (id, revision) values (1, 0);

create table providers (
  id text primary key,
  name text not null
) strict;

create table markets (
  id text primary key,
  name text not null,
  kind text not null check (kind in ('exchange', 'fx')),
  covered_from text not null,
  covered_to text not null,
  check (covered_from <= covered_to)
) strict;
create unique index one_fx_calendar on markets (kind) where kind = 'fx';

create table market_closures (
  market text not null references markets (id),
  date text not null,
  primary key (market, date)
) strict, without rowid;

create table default_routes (
  dataset text primary key check (dataset in ('fx', 'prices', 'splits')),
  provider text not null references providers (id)
) strict;

create table assets (
  id text primary key,
  name text not null,
  market text not null references markets (id),
  currency text not null
) strict;

create table symbols (
  provider text not null references providers (id),
  symbol text not null,
  asset text not null references assets (id),
  primary key (provider, symbol),
  unique (asset, provider)
) strict, without rowid;

-- An override needs a symbol at the provider it names.
create table asset_routes (
  asset text not null,
  dataset text not null check (dataset in ('prices', 'splits')),
  provider text not null,
  primary key (asset, dataset),
  foreign key (asset, provider) references symbols (asset, provider)
) strict, without rowid;

create table portfolios (
  id text primary key,
  name text not null,
  base_currency text not null,
  status text not null check (status in ('active', 'closed'))
) strict;

create table snapshots (
  portfolio text not null references portfolios (id),
  date text not null,
  primary key (portfolio, date)
) strict, without rowid;

-- A security has an asset and a quantity, cash has a currency and an amount.
create table holdings (
  portfolio text not null,
  date text not null,
  asset text references assets (id),
  quantity text,
  currency text,
  amount text,
  foreign key (portfolio, date) references snapshots (portfolio, date),
  unique (portfolio, date, asset),
  unique (portfolio, date, currency),
  check ((asset is null) = (quantity is null)),
  check ((currency is null) = (amount is null)),
  check ((asset is null) <> (currency is null))
) strict;
