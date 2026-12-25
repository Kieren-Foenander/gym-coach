import { D1Client } from "@effect/sql-d1"
import { Effect, Option } from "effect"
import { SqlClient } from "effect/sql"
import type * as Statement from "effect/sql/Statement"

/**
 * Runs statements as one: all of them or none, with nothing else in between. D1 cannot hold a
 * transaction open, but runs a batch atomically; the tests' SQLite runs them in a transaction.
 */
export const atomically = <A>(statements: ReadonlyArray<Statement.Statement<A>>) =>
  Effect.gen(function* () {
    const d1 = yield* Effect.serviceOption(D1Client.D1Client)

    if (Option.isSome(d1)) return yield* d1.value.batch(statements)

    const sql = yield* SqlClient.SqlClient

    return yield* sql.withTransaction(Effect.forEach(statements, (statement) => statement))
  })
