import { env } from "cloudflare:workers"
import { D1Client } from "@effect/sql-d1"
import { Layer, ManagedRuntime, Option, String as Str } from "effect"
import type { BraintrustSettings } from "./braintrust"

export const DbLive = D1Client.layer({ db: env.DB, transformResultNames: Str.snakeToCamel }).pipe(Layer.orDie)

/** One runtime per isolate. Bindings come from `cloudflare:workers`, so nothing here waits on a request. */
export const runtime = ManagedRuntime.make(DbLive)

export const signupCode = (): string | undefined => env.SIGNUP_CODE || undefined

/** The Alchemy stage this Worker was deployed as, such as prod, pr-21 or dev_<user>. */
export const stage = (): string => env.STAGE

/** Where MCP tool calls are traced, when it is set up. */
export const braintrust = (): Option.Option<BraintrustSettings> =>
  env.BRAINTRUST_API_KEY && env.BRAINTRUST_PROJECT_ID
    ? Option.some({ apiKey: env.BRAINTRUST_API_KEY, projectId: env.BRAINTRUST_PROJECT_ID })
    : Option.none()
