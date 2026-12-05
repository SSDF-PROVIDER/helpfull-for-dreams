import type { QueryResult, QueryResultRow } from "pg";

/** Anything that can run a query: a Pool or a PoolClient inside a transaction. */
export interface Db {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}
