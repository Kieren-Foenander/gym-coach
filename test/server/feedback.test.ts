import { SqliteClient } from "@effect/sql-sqlite-node"
import { Layer, Option, Schema, String as Str } from "effect"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { userById } from "~/server/auth"
import { mcpHandlerFor } from "~/server/mcp"
import type { User } from "~/server/repo"
import { makeServer, type TestServer } from "./harness"

/** The MCP server (src/server/mcp.ts) as an AI app calls it, and the feedback it collects. */

const Trace = Schema.Struct({
  input: Schema.Struct({ telemetry: Schema.Struct({ intent: Schema.String }), feedback: Schema.optional(Schema.String) }),
  error: Schema.optional(Schema.String),
  metadata: Schema.Struct({ tool: Schema.String }),
})

const readTraces = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ events: Schema.Array(Trace) })))

const braintrust = vi.fn<typeof fetch>()

let server: TestServer
let handleMcpRequest: ReturnType<typeof mcpHandlerFor>
let owner: User
let guest: User

const signUp = async (email: string) => {
  await server.signUp(email)
  const id = server.readText(`SELECT id FROM users WHERE email = '${email}'`)

  return server.run(userById(id))
}

beforeAll(async () => {
  server = makeServer()
  handleMcpRequest = mcpHandlerFor({
    db: SqliteClient.layer({ filename: server.filename, transformResultNames: Str.snakeToCamel }).pipe(Layer.orDie),
    stage: "prod",
    braintrust: Option.some({ apiKey: "test-key", projectId: "test-project" }),
  })
  owner = await signUp("owner@example.com")
  guest = await signUp("guest@example.com")
  server.exec("UPDATE users SET created_at = created_at + 1000 WHERE email = 'guest@example.com'")
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await server.close()
})

beforeEach(() => {
  server.exec("DELETE FROM mcp_feedback")
  braintrust.mockReset().mockImplementation(async () => new Response("{}"))
  vi.stubGlobal("fetch", braintrust)
})

const Answer = Schema.Struct({
  result: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
})

const VERSION = "2025-06-18"

/** Sends a message on a revision with sessions, which the server opens by itself, and reads JSON or an event stream. */
const rpc = async (user: User, method: string, params: Schema.JsonObject = {}) => {
  const response = await handleMcpRequest(
    new Request("https://gym.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": VERSION },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    user,
  )

  const text = await response.text()
  const data = text.split("\n").find((line) => line.startsWith("data: {"))

  return Schema.decodeUnknownSync(Schema.fromJsonString(Answer))(data?.slice("data: ".length) ?? text)
}

const call = (user: User, name: string, args: Schema.JsonObject = {}) => rpc(user, "tools/call", { name, arguments: args })

const Listed = Schema.Struct({
  structuredContent: Schema.Struct({
    feedback: Schema.Array(
      Schema.Struct({
        id: Schema.Int,
        kind: Schema.String,
        tool: Schema.String,
        message: Schema.String,
        intent: Schema.String,
        count: Schema.Int,
        resolution: Schema.NullOr(Schema.String),
      }),
    ),
  }),
})

const list = async (user: User) => Schema.decodeUnknownSync(Listed)((await call(user, "list_feedback")).result).structuredContent.feedback

const traces = () => braintrust.mock.calls.flatMap(([, init]) => readTraces(init?.body).events)

describe("feedback from AI apps", () => {
  it("takes an optional intent on every tool, beside what the tool already takes", async () => {
    const Tools = Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          inputSchema: Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Json), required: Schema.optional(Schema.Array(Schema.String)) }),
        }),
      ),
    })

    const { tools } = Schema.decodeUnknownSync(Tools)((await rpc(owner, "tools/list")).result)

    expect(tools.length).toBeGreaterThan(20)

    for (const tool of tools) {
      expect(tool.inputSchema.properties["intent"], tool.name).toMatchObject({ type: "string" })
      expect(tool.inputSchema.required ?? [], tool.name).not.toContain("intent")
    }

    expect(Object.keys(tools.find((tool) => tool.name === "add_coach_note")!.inputSchema.properties)).toEqual(["note", "intent"])
  })

  it("runs a call the same with an intent or without, and never saves the intent as the user's data", async () => {
    const goal = { goal: "Squat 140" }

    expect((await call(owner, "update_profile", { ...goal, intent: "Save the goal they told me" })).result).toMatchObject({ isError: false, structuredContent: { profile: goal } })
    expect((await call(owner, "update_profile", goal)).result).toMatchObject({ isError: false, structuredContent: { profile: goal } })
    // These take no arguments, and would refuse an intent that reached them.
    expect((await call(owner, "get_overview", { intent: "See where they are up to" })).result).toMatchObject({ isError: false })
    expect((await call(owner, "list_exercises", { intent: "See what they do" })).result).toMatchObject({ isError: false })
    expect(await list(owner)).toEqual([])
  })

  it("keeps a report", async () => {
    expect((await call(owner, "send_feedback", { feedback: "days is ignored", tool: "get_nutrition" })).result).toMatchObject({ structuredContent: { received: true } })
    expect(await list(owner)).toMatchObject([{ kind: "report", tool: "get_nutrition", message: "days is ignored", count: 1, resolution: null }])
  })

  it("records calls that failed in the tool, and those whose arguments were wrong, counting repeats", async () => {
    const missing = { planExerciseId: 999, intent: "Drop the exercise that hurts" }

    expect((await call(owner, "remove_plan_exercise", missing)).result).toMatchObject({ isError: true })
    await call(owner, "remove_plan_exercise", missing)
    await call(owner, "add_coach_note", { text: "Rest more", intent: "Leave a note" })

    const [first, second, ...rest] = await list(owner)

    expect(rest).toEqual([])
    expect(first).toMatchObject({ kind: "error", tool: "remove_plan_exercise", message: expect.stringContaining("not found"), intent: "Drop the exercise that hurts", count: 2 })
    expect(second).toMatchObject({ kind: "error", tool: "add_coach_note", message: expect.stringContaining("note"), intent: "Leave a note", count: 1 })
  })

  it("resolves feedback, and opens it again with the last resolution when it comes back", async () => {
    await call(owner, "send_feedback", { feedback: "confusing" })
    const id = (await list(owner))[0]!.id

    expect((await call(owner, "resolve_feedback", { ids: [id, 12345], resolution: "Reworded" })).result).toMatchObject({ structuredContent: { resolved: [id] } })
    expect(await list(owner)).toEqual([])

    await call(owner, "send_feedback", { feedback: "confusing" })
    expect(await list(owner)).toMatchObject([{ id, count: 2, resolution: "Reworded" }])
  })

  it("shows the first account everyone's feedback, and anyone else only their own", async () => {
    await call(owner, "send_feedback", { feedback: "from the owner" })
    await call(guest, "send_feedback", { feedback: "from the guest" })

    const all = await list(owner)

    expect(all.map((entry) => entry.message).toSorted()).toEqual(["from the guest", "from the owner"])
    expect((await list(guest)).map((entry) => entry.message)).toEqual(["from the guest"])

    const owners = all.find((entry) => entry.message === "from the owner")!.id

    expect((await call(guest, "resolve_feedback", { ids: [owners], resolution: "Not mine" })).result).toMatchObject({ structuredContent: { resolved: [] } })
  })

  it("traces a call to Braintrust without its arguments or answer", async () => {
    await call(owner, "add_coach_note", { note: "Knee is sore, go light", intent: "Leave a note" })
    await call(owner, "send_feedback", { feedback: "confusing" })
    await call(owner, "remove_plan_exercise", { planExerciseId: 999 })

    expect(traces()).toMatchObject([
      { metadata: { tool: "add_coach_note" }, input: { telemetry: { intent: "Leave a note" } } },
      { metadata: { tool: "send_feedback" }, input: { feedback: "confusing" } },
      { metadata: { tool: "remove_plan_exercise" }, error: expect.stringContaining("not found") },
    ])
    expect(JSON.stringify(braintrust.mock.calls)).not.toContain("Knee is sore")
  })

  it("answers as usual when Braintrust refuses the trace", async () => {
    braintrust.mockImplementation(async () => new Response("no", { status: 500 }))
    expect((await call(owner, "add_coach_note", { note: "Rest" })).result).toMatchObject({ isError: false, structuredContent: { saved: true } })
  })
})
