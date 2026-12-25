import { Clock, Effect, Layer, Option, Schema, Struct } from "effect"
import { McpSchema, McpServer } from "effect/ai"
import { SqlClient } from "effect/sql"
import { sendTrace, type BraintrustSettings } from "./braintrust"
import { CurrentUser } from "./repo"

/**
 * How AI apps say what is wrong with the MCP server (src/server/mcp.ts), so its tools can be fixed.
 * Reports come from send_feedback. Failed calls are recorded without the app doing anything,
 * including those whose arguments never got as far as a tool. list_feedback reads both back.
 */

const MAX_MESSAGE = 4000
const MAX_INTENT = 500

export interface NewFeedback {
  readonly kind: "report" | "error"
  readonly tool: string
  readonly message: string
  readonly intent: string
}

export interface Feedback extends NewFeedback {
  readonly id: number
  readonly count: number
  /** Epoch milliseconds. */
  readonly firstSeen: number
  readonly lastSeen: number
  /** How it was dealt with last time, when it has come back since. */
  readonly resolution: string | null
}

export const recordFeedback = Effect.fn("recordFeedback")(function* (feedback: NewFeedback) {
  const sql = yield* SqlClient.SqlClient
  const user = yield* CurrentUser
  const now = yield* Clock.currentTimeMillis

  yield* sql`
    INSERT INTO mcp_feedback (user_id, kind, tool, message, intent, first_seen, last_seen)
    VALUES (${user.id}, ${feedback.kind}, ${feedback.tool}, ${feedback.message.slice(0, MAX_MESSAGE)},
      ${feedback.intent.slice(0, MAX_INTENT)}, ${now}, ${now})
    ON CONFLICT (user_id, kind, tool, message) DO UPDATE SET
      count = count + 1, intent = excluded.intent, last_seen = excluded.last_seen, resolved_at = NULL`
})

/** Everyone handles their own feedback. The first account, whoever set the app up, handles everyone's. */
const handledBy = (sql: SqlClient.SqlClient, userId: string) =>
  sql`(user_id = ${userId} OR ${userId} = (SELECT id FROM users ORDER BY created_at, rowid LIMIT 1))`

/** What is still to be dealt with: reports first, then errors, the most frequent leading. */
export const listFeedback = Effect.fn("listFeedback")(function* (limit: number) {
  const sql = yield* SqlClient.SqlClient
  const user = yield* CurrentUser

  return yield* sql<Feedback>`
    SELECT id, kind, tool, message, intent, count, first_seen, last_seen, resolution FROM mcp_feedback
    WHERE resolved_at IS NULL AND ${handledBy(sql, user.id)}
    ORDER BY kind DESC, count DESC, last_seen DESC, id DESC LIMIT ${limit}`
})

/** Marks feedback as dealt with, and answers the ids that were open. */
export const resolveFeedback = Effect.fn("resolveFeedback")(function* (ids: ReadonlyArray<number>, resolution: string) {
  const sql = yield* SqlClient.SqlClient
  const user = yield* CurrentUser
  const now = yield* Clock.currentTimeMillis

  // The ids go in as one JSON value because D1 takes at most 100 bound values in a query.
  const rows = yield* sql<{ id: number }>`
    UPDATE mcp_feedback SET resolved_at = ${now}, resolution = ${resolution}
    WHERE resolved_at IS NULL AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
      AND ${handledBy(sql, user.id)}
    RETURNING id`

  return rows.map((row) => row.id)
})

// ---------------------------------------------------------------- every tool

const INTENT = {
  type: "string",
  description:
    "Why you are calling this tool: the task it is for, in one sentence. It helps the app's maintainer improve the tools. Leave out personal details.",
}

/** The parts of a call's raw arguments that are about the call and not for the tool. */
const About = Schema.Struct({ intent: Schema.optional(Schema.String), feedback: Schema.optional(Schema.String) })

const readAbout = (args: Schema.Json | undefined) => Option.getOrElse(Schema.decodeUnknownOption(About)(args ?? {}), (): typeof About.Type => ({}))

const Properties = Schema.Record(Schema.String, Schema.Json)

const withIntent = (tool: McpSchema.Tool) => {
  const properties = Option.getOrElse(Schema.decodeUnknownOption(Properties)(tool.inputSchema["properties"]), () => ({}))

  return new McpSchema.Tool({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: { ...tool.inputSchema, properties: { ...properties, intent: INTENT } },
    outputSchema: tool.outputSchema,
    annotations: tool.annotations,
    icons: tool.icons,
    _meta: tool._meta,
  })
}

const asObject = Schema.decodeUnknownOption(Properties)

/** What the tool itself gets. A tool with no arguments refuses any it is given, `intent` included. */
const withoutIntent = (args: Schema.Json | undefined) =>
  Option.match(asObject(args), {
    onNone: () => args,
    onSome: (given) => Struct.omit(given, ["intent"]),
  })

/** A tool's declared failure, as the text of its answer. */
const readFailure = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ error: Schema.String })))

const failureText = (result: McpSchema.CallToolResult) => {
  const text = result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n")

  return Option.match(readFailure(text), { onNone: () => text, onSome: (failure) => failure.error })
}

/**
 * The MCP server's registry, changed so that every tool registered with it takes an `intent`, and
 * every call is watched: a failed one is recorded as feedback, and all are traced when Braintrust is
 * set up. Done here, and not tool by tool, so a new tool cannot be left out.
 */
export const watchedRegistry = (braintrust: Option.Option<BraintrustSettings>) =>
  Layer.effect(
    McpServer.McpServer,
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer
      const sql = yield* SqlClient.SqlClient

      const watch = Effect.fnUntraced(function* (tool: string, about: typeof About.Type, start: number, error: string | undefined) {
        const intent = about.intent ?? ""
        const user = yield* Effect.serviceOption(CurrentUser)

        if (error !== undefined && Option.isSome(user)) {
          yield* recordFeedback({ kind: "error", tool, message: error, intent }).pipe(
            Effect.provideService(CurrentUser, user.value),
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchCause((cause) => Effect.logError("Recording a failed MCP call failed", cause)),
          )
        }

        if (Option.isSome(braintrust)) {
          const end = yield* Clock.currentTimeMillis

          yield* sendTrace(braintrust.value, { tool, intent, feedback: about.feedback, error, start, end })
        }
      })

      return McpServer.McpServer.of({
        ...registry,
        addTool: (options) =>
          registry.addTool({
            ...options,
            tool: withIntent(options.tool),
            handle: (args: Schema.Json | undefined) =>
              Effect.flatMap(Clock.currentTimeMillis, (start) => {
                const about = readAbout(args)

                return options.handle(withoutIntent(args)).pipe(
                  Effect.tap((result) =>
                    watch(options.tool.name, about, start, result instanceof McpSchema.CallToolResult && result.isError === true ? failureText(result) : undefined),
                  ),
                  Effect.tapError((error) => watch(options.tool.name, about, start, error.message)),
                )
              }),
          }),
      })
    }),
  )
