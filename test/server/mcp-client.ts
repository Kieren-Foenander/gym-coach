import { SqliteClient } from "@effect/sql-sqlite-node"
import { Layer, Option, Schema, String as Str } from "effect"
import { userById } from "~/server/auth"
import { mcpHandlerFor } from "~/server/mcp"
import type { TestServer } from "./harness"

const Answer = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      structuredContent: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
      /** The message alone, when a tool refused. */
      content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    }),
  ),
  /** What the server says to arguments that do not fit the tool. */
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
})

/** Calls the MCP server's tools (src/server/mcp.ts) as an AI app connected to an account does. */
export const mcpFor = async (server: TestServer, email: string) => {
  const handle = mcpHandlerFor({
    db: SqliteClient.layer({ filename: server.filename, transformResultNames: Str.snakeToCamel }).pipe(Layer.orDie),
    stage: "test",
    braintrust: Option.none(),
  })

  const user = await server.run(userById(server.readText(`SELECT id FROM users WHERE email = '${email}'`)))

  /** Runs a tool and returns its answer, or `{ error }` when it refused. */
  return async (name: string, args: Schema.JsonObject = {}) => {
    const response = await handle(
      new Request("https://gym.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
      user,
    )

    const text = await response.text()
    const data = text.split("\n").find((line) => line.startsWith("data: {"))

    const { result, error } = Schema.decodeUnknownSync(Schema.fromJsonString(Answer))(data?.slice("data: ".length) ?? text)

    return result?.structuredContent ?? { error: error?.message ?? result?.content[0]?.text ?? "No answer" }
  }
}
