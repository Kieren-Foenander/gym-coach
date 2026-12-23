import { Effect } from "effect"

/**
 * Optional tracing of MCP tool calls to Braintrust, whose Patterns page looks for recurring problems
 * in them. Off unless both settings are given (BRAINTRUST_API_KEY and BRAINTRUST_PROJECT_ID).
 *
 * A trace leaves out the call's arguments and its answer, because those are someone's health and
 * training data. It has the tool, what the call was for, how long it took and any error.
 */

export interface BraintrustSettings {
  readonly apiKey: string
  readonly projectId: string
}

export interface ToolTrace {
  readonly tool: string
  readonly intent: string
  /** What send_feedback was told. */
  readonly feedback?: string | undefined
  readonly error?: string | undefined
  /** Epoch milliseconds. */
  readonly start: number
  readonly end: number
}

const API = "https://api.braintrust.dev"

/** Sends one trace. It never fails: a call must work the same when Braintrust is slow or down. */
export const sendTrace = ({ apiKey, projectId }: BraintrustSettings, trace: ToolTrace) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(`${API}/v1/project_logs/${projectId}/insert`, {
      method: "POST",
      signal,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            input: { telemetry: { intent: trace.intent }, feedback: trace.feedback },
            error: trace.error,
            metadata: { server: "gym", tool: trace.tool },
            metrics: { start: trace.start / 1000, end: trace.end / 1000 },
            span_attributes: { name: `tools/call ${trace.tool}`, type: "tool" },
          },
        ],
      }),
    })

    await response.body?.cancel()

    if (!response.ok) throw new Error(`Braintrust answered ${response.status}`)
  }).pipe(
    Effect.timeout("2 seconds"),
    Effect.catchCause((cause) => Effect.logWarning("Sending a trace to Braintrust failed", cause)),
  )
