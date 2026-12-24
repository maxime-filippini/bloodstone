// The catalog in SQLite, as D1 runs it. Everything a call reads or writes goes in one batch, which
// D1 runs as one transaction:
// - A read sees one revision, whatever registers meanwhile.
// - A registration reads, judges, then writes in a second batch. That batch fails as a whole when
//   the revision has moved since the read, and the registration starts again.
// Lists travel as one JSON parameter, because D1 allows only 100 parameters in a statement.
import {
  CatalogAsset,
  CatalogMarket,
  CatalogPortfolio,
  CatalogPortfolioSummary,
  CatalogProvider,
  CatalogRoute,
  Snapshot,
} from "@bloodstone/contracts";
import { Data, Effect, Schedule, Schema } from "effect";
import { Catalog, CatalogUnavailable } from "./catalog.ts";
import { judge, type Registration } from "./rules.ts";

export interface Statement {
  readonly sql: string;
  readonly params: ReadonlyArray<string | number>;
}

/** `reason` is what SQLite says about a constraint, or a kind of fault. It holds no value. */
export class DatabaseError extends Data.TaggedError("DatabaseError")<{
  readonly reason: string;
}> {
  /** Keeps the part of a driver's message that cannot quote data. */
  static readonly from = (error: unknown) => {
    const message = error instanceof Error ? error.message : "";
    const constraint = /\b(?:NOT NULL|UNIQUE|FOREIGN KEY) constraint failed(?:: [\w., ]+)?/;
    return new DatabaseError({
      reason:
        constraint.exec(message)?.[0] ??
        /\bCHECK constraint failed|\bSQLITE_[A-Z_]+/.exec(message)?.[0] ??
        "The database did not answer.",
    });
  };
}

/** Runs the statements in order as one transaction, and returns the rows of each. */
export type Batch = (
  statements: ReadonlyArray<Statement>,
) => Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, DatabaseError>;

/** The registration was judged against a revision that is no longer the current one. */
class Stale extends Data.TaggedError("Stale") {}

export const makeSql = (batch: Batch): Catalog["Service"] => {
  /** Reads the revision and one table per name, all from the same transaction. */
  const read = <const Tables extends Record<string, Table<unknown>>>(tables: Tables) =>
    batch([
      { sql: "select revision from catalog_revision", params: [] },
      ...Object.values(tables).map(({ statement }) => statement),
    ]).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(([head, ...results]) =>
        Effect.gen(function* () {
          const [{ revision }] = yield* decode(Schema.Tuple([Revision]), head);
          const content: Record<string, unknown> = {};
          for (const [index, [name, { row }]] of Object.entries(tables).entries()) {
            content[name] = yield* decode(Schema.Array(row), results[index]);
          }
          return { revision, ...content } as { readonly revision: number } & {
            readonly [Name in keyof Tables]: Tables[Name] extends Table<infer Row>
              ? ReadonlyArray<Row>
              : never;
          };
        }),
      ),
    );

  const attempt = Effect.fnUntraced(function* (registration: Registration) {
    // No record has an empty ID, so the reads that this registration does not need find nothing.
    const marketId = registration._tag === "market" ? registration.market.id : "";
    const registered =
      registration._tag === "portfolio" ? registration.portfolio : { id: "", snapshots: [] };
    const { revision, market, portfolio, snapshots, ...known } = yield* read({
      providers,
      markets: marketKinds,
      market: marketById(marketId),
      routes,
      assets: assetsFor(registration),
      portfolio: portfolioById(registered.id),
      snapshots: snapshotsOn(registered),
    });
    const [old] = portfolio;
    const change = yield* Effect.fromResult(
      judge(
        {
          ...known,
          market: market[0],
          portfolio: old && { ...old, snapshots: snapshots.map(withoutPortfolio) },
        },
        registration,
      ),
    );
    if (change === undefined) return { revision, changed: false };

    yield* batch([
      {
        sql: `update catalog_revision
              set revision = case when revision = ?1 then revision + 1 end`,
        params: [revision],
      },
      ...writes(change),
    ]).pipe(
      Effect.mapError((error) =>
        error.reason.endsWith("catalog_revision.revision") ? new Stale() : unavailable(error),
      ),
    );
    return { revision: revision + 1, changed: true };
  });

  return {
    register: (registration) =>
      attempt(registration).pipe(
        Effect.retry({
          while: (error) => error._tag === "Stale",
          schedule: Schedule.jittered(Schedule.exponential("10 millis")),
          times: 8,
        }),
        Effect.catchTag(
          "Stale",
          () => new CatalogUnavailable({ reason: "Other registrations kept getting ahead." }),
        ),
      ),
    providers: read({ providers }),
    markets: read({ markets }),
    routes: read({ routes }),
    assets: read({ assets }),
    portfolios: read({ portfolios: summaries }),
    portfolio: (id) =>
      Effect.gen(function* () {
        const { revision, headers, snapshots } = yield* read({
          headers: portfolioById(id),
          snapshots: snapshotsOf(id),
        });
        const [header] = headers;
        if (header === undefined) {
          return yield* Effect.fail({ _tag: "portfolio_not_found", portfolio: id } as const);
        }
        return {
          revision,
          portfolio: { ...header, snapshots: snapshots.map(withoutPortfolio) },
        };
      }),
    capture: (interval) =>
      Effect.map(
        read({
          providers,
          markets,
          routes,
          assets,
          headers: activePortfolios,
          snapshots: snapshotsIn(interval.from, interval.to),
        }),
        ({ headers, snapshots, ...rest }) => {
          const byPortfolio = Map.groupBy(snapshots, ({ portfolio }) => portfolio);
          const portfolios = headers.map((header) => ({
            ...header,
            snapshots: (byPortfolio.get(header.id) ?? []).map(withoutPortfolio),
          }));
          return { ...rest, portfolios };
        },
      ),
  };
};

const unavailable = ({ reason }: DatabaseError) => new CatalogUnavailable({ reason });

/** A row that breaks its contract is a defect. Its description leaves the row out. */
const decode = <A>(schema: Schema.ConstraintDecoder<A>, rows: unknown): Effect.Effect<A> =>
  Schema.decodeUnknownEffect(schema)(rows).pipe(
    Effect.catch(() => Effect.die(new Error("The catalog holds a row that breaks its contract."))),
  );

// Reads. SQLite gathers nested lists into JSON text, so that one row is one record.

interface Table<Row> {
  readonly statement: Statement;
  readonly row: Schema.ConstraintDecoder<Row>;
}

const table = <Row>(
  row: Schema.ConstraintDecoder<Row>,
  sql: string,
  ...params: ReadonlyArray<string>
): Table<Row> => ({ row, statement: { sql, params } });

/** The schema of a record whose `fields` SQLite wrote as JSON text. */
const nested = <S extends Schema.Constraint>(schema: S) => Schema.fromJsonString(schema);

const Revision = Schema.Struct({ revision: Schema.Int });

const providers = table(CatalogProvider, "select id, name from providers order by id");

const Market = Schema.Struct({
  ...CatalogMarket.fields,
  closures: nested(CatalogMarket.fields.closures),
});
const selectMarkets = `
  select id, name, kind, covered_from, covered_to, (
    select json_group_array(date order by date) from market_closures where market = markets.id
  ) as closures
  from markets`;
const markets = table(Market, `${selectMarkets} order by id`);
const marketById = (id: string) => table(Market, `${selectMarkets} where id = ?1`, id);

const marketKinds = table(
  Schema.Struct({ id: CatalogMarket.fields.id, kind: CatalogMarket.fields.kind }),
  "select id, kind from markets",
);

const routes = table(CatalogRoute, "select dataset, provider from default_routes order by dataset");

const Asset = Schema.Struct({
  ...CatalogAsset.fields,
  symbols: nested(CatalogAsset.fields.symbols),
  routes: nested(CatalogAsset.fields.routes),
});
const selectAssets = `
  select id, name, market, currency, (
     select json_group_array(
       json_object('provider', provider, 'symbol', symbol) order by provider
     ) from symbols where asset = assets.id
   ) as symbols, (
     select json_group_array(
       json_object('dataset', dataset, 'provider', provider) order by dataset
     ) from asset_routes where asset = assets.id
   ) as routes
   from assets`;
const assets = table(Asset, `${selectAssets} order by id`);
/** The assets that a registration names, and those that own a symbol it claims. */
const assetsFor = (registration: Registration) => {
  const claimed = registration._tag === "assets" ? registration.assets : [];
  const held =
    registration._tag === "portfolio"
      ? registration.portfolio.snapshots.flatMap(({ holdings }) =>
          holdings.flatMap((holding) => (holding._tag === "security" ? [holding.asset] : [])),
        )
      : [];
  return table(
    Asset,
    `${selectAssets} where id in (select value from json_each(?1)) or id in (
       select asset from json_each(?2) as claimed join symbols
         on provider = claimed.value ->> 'provider' and symbol = claimed.value ->> 'symbol'
     )`,
    JSON.stringify([...new Set([...claimed.map(({ id }) => id), ...held])]),
    JSON.stringify(claimed.flatMap(({ symbols }) => symbols)),
  );
};

const { snapshots: _, ...header } = CatalogPortfolio.fields;
const Header = Schema.Struct(header);
const selectHeaders = "select id, name, base_currency, status from portfolios";
const portfolioById = (id: string) => table(Header, `${selectHeaders} where id = ?1`, id);
const activePortfolios = table(Header, `${selectHeaders} where status = 'active' order by id`);

const summaries = table(
  CatalogPortfolioSummary,
  `select id, name, base_currency, status, count(date) as snapshot_count,
     min(date) as first_snapshot, max(date) as last_snapshot
   from portfolios left join snapshots on portfolio = id
   group by id order by id`,
);

const PortfolioSnapshot = Schema.Struct({
  portfolio: CatalogPortfolio.fields.id,
  date: Snapshot.fields.date,
  holdings: nested(Snapshot.fields.holdings),
});
const withoutPortfolio = ({ date, holdings }: typeof PortfolioSnapshot.Type): Snapshot => ({
  date,
  holdings,
});
const selectSnapshots = (where: string, ...params: ReadonlyArray<string>) =>
  table(
    PortfolioSnapshot,
    `select portfolio, date, (
       select json_group_array(json(
         case when asset is null
           then json_object('_tag', 'cash', 'currency', currency, 'amount', amount)
           else json_object('_tag', 'security', 'asset', asset, 'quantity', quantity)
         end
       ) order by asset is null, asset, currency)
       from holdings where holdings.portfolio = s.portfolio and holdings.date = s.date
     ) as holdings
     from snapshots as s where ${where} order by portfolio, date`,
    ...params,
  );
const snapshotsOf = (portfolio: string) => selectSnapshots("portfolio = ?1", portfolio);
const snapshotsOn = ({ id, snapshots }: Pick<CatalogPortfolio, "id" | "snapshots">) =>
  selectSnapshots(
    "portfolio = ?1 and date in (select value from json_each(?2))",
    id,
    JSON.stringify(snapshots.map(({ date }) => date)),
  );
/** Of the active portfolios, with the snapshot still in force on `from`. */
const snapshotsIn = (from: string, to: string) =>
  selectSnapshots(
    `portfolio in (select id from portfolios where status = 'active') and date <= ?2
     and date >= coalesce(
       (select max(date) from snapshots where portfolio = s.portfolio and date <= ?1), ''
     )`,
    from,
    to,
  );

// Writes

const writes = (change: Registration): ReadonlyArray<Statement> => {
  switch (change._tag) {
    case "provider": {
      const { id, name } = change.provider;
      return [
        {
          sql: `insert into providers (id, name) values (?1, ?2)
                on conflict (id) do update set name = excluded.name`,
          params: [id, name],
        },
      ];
    }
    case "market": {
      const { id, name, kind, covered_from, covered_to, closures } = change.market;
      return [
        {
          sql: `insert into markets (id, name, kind, covered_from, covered_to)
                values (?1, ?2, ?3, ?4, ?5)
                on conflict (id) do update set name = excluded.name,
                  covered_from = excluded.covered_from, covered_to = excluded.covered_to`,
          params: [id, name, kind, covered_from, covered_to],
        },
        { sql: "delete from market_closures where market = ?1", params: [id] },
        {
          sql: `insert into market_closures (market, date)
                select ?1, value from json_each(?2)`,
          params: [id, JSON.stringify(closures)],
        },
      ];
    }
    case "route": {
      const { dataset, provider } = change.route;
      return [
        {
          sql: `insert into default_routes (dataset, provider) values (?1, ?2)
                on conflict (dataset) do update set provider = excluded.provider`,
          params: [dataset, provider],
        },
      ];
    }
    case "assets": {
      const params = [JSON.stringify(change.assets)];
      const registered = "(select value ->> 'id' from json_each(?1))";
      return [
        {
          // "where true" keeps SQLite from reading "on conflict" as part of a join.
          sql: `insert into assets (id, name, market, currency)
                select value ->> 'id', value ->> 'name', value ->> 'market', value ->> 'currency'
                from json_each(?1) where true
                on conflict (id) do update set name = excluded.name`,
          params,
        },
        { sql: `delete from asset_routes where asset in ${registered}`, params },
        { sql: `delete from symbols where asset in ${registered}`, params },
        {
          sql: `insert into symbols (asset, provider, symbol)
                select a.value ->> 'id', s.value ->> 'provider', s.value ->> 'symbol'
                from json_each(?1) as a, json_each(a.value, '$.symbols') as s`,
          params,
        },
        {
          sql: `insert into asset_routes (asset, dataset, provider)
                select a.value ->> 'id', r.value ->> 'dataset', r.value ->> 'provider'
                from json_each(?1) as a, json_each(a.value, '$.routes') as r`,
          params,
        },
      ];
    }
    case "portfolio": {
      const { id, name, base_currency, status, snapshots } = change.portfolio;
      const params = [id, JSON.stringify(snapshots)];
      return [
        {
          sql: `insert into portfolios (id, name, base_currency, status) values (?1, ?2, ?3, ?4)
                on conflict (id) do update set name = excluded.name, status = excluded.status`,
          params: [id, name, base_currency, status],
        },
        {
          sql: `insert into snapshots (portfolio, date)
                select ?1, value ->> 'date' from json_each(?2)`,
          params,
        },
        {
          sql: `insert into holdings (portfolio, date, asset, quantity, currency, amount)
                select ?1, s.value ->> 'date', h.value ->> 'asset', h.value ->> 'quantity',
                  h.value ->> 'currency', h.value ->> 'amount'
                from json_each(?2) as s, json_each(s.value, '$.holdings') as h`,
          params,
        },
      ];
    }
  }
};
