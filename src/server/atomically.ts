import { D1Client } from "@effect/sql-d1"
import { Effect, Option } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { batch, type BatchResults, type BoundQuery, type Cardinality } from "reylo"
import { effect } from "reylo/effect"

/** A query from src/server/sql with its parameters, as `query.bindParams()` makes it. */
export type Bound = Pick<BoundQuery<any, any, Cardinality, "sqlite">, "query" | "params">

const runAll = Effect.fnUntraced(function* (queries: ReadonlyArray<Bound>) {
  const d1 = yield* Effect.serviceOption(D1Client.D1Client)

  if (Option.isSome(d1)) {
    return yield* Effect.tryPromise({
      try: () => batch(d1.value.config.db, queries),
      catch: (cause) =>
        new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause, message: "Failed to run a batch", operation: "batch" }) }),
    })
  }

  const sql = yield* SqlClient.SqlClient

  return yield* sql.withTransaction(Effect.forEach(queries, ({ query, params }) => effect(query, params)))
})

/**
 * Runs queries as one: all of them or none, with nothing else in between. D1 cannot hold a
 * transaction open, but runs a batch atomically; the tests' SQLite runs them in a transaction.
 * Answers each query's result, in order.
 */
export const atomically = <const T extends ReadonlyArray<Bound>>(queries: T): Effect.Effect<BatchResults<T>, SqlError.SqlError, SqlClient.SqlClient> =>
  // SAFETY: each query answers what BatchResults says for it, in the same order; running them as a list only loses which is which.
  runAll(queries) as Effect.Effect<BatchResults<T>, SqlError.SqlError, SqlClient.SqlClient>
