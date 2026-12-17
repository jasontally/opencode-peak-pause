import { describe, expect, test } from "bun:test"
import { Effect, Exit, Fiber } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { CATALOG_URL, catalogSource, extractRules, fetchRules, hasTimeCondition } from "../src/catalog.js"

const body = {
  "opencode-go": {
    id: "opencode-go",
    models: {
      "deepseek-v4.1-flash": {
        id: "deepseek-v4.1-flash",
        canonical_id: "deepseek/deepseek-v4.1-flash-1017",
        cost: {
          text: {
            input: { price: 0.075, cache: { read: 0.0015, write: { "5m": 0.3, "1h": 0.6 } } },
            output: { price: 0.3 },
          },
          multipliers: [
            {
              when: {
                utc_days: { in: ["mon", "tue", "wed", "thu", "fri"] },
                any: [
                  { all: [{ utc_hours: { gte: "01:00" } }, { utc_hours: { lt: "04:00" } }] },
                  { all: [{ utc_hours: { gte: "06:00" } }, { utc_hours: { lt: "10:00" } }] },
                ],
              },
              factor: 2,
            },
            { when: { service_tier: { equals: "flex" } }, factor: 0.5 },
          ],
        },
      },
      flat: {
        id: "flat",
        cost: { multipliers: [{ when: { service_tier: { equals: "flex" } }, factor: 0.5 }] },
      },
      broken: "not a model",
    },
  },
  "no-models": {},
}

describe("hasTimeCondition", () => {
  test("finds hours nested under combinators", () => {
    expect(hasTimeCondition({ utc_hours: { gte: "01:00" } })).toBe(true)
    expect(hasTimeCondition({ not: { utc_days: { in: ["sat"] } } })).toBe(true)
    expect(hasTimeCondition({ any: [{ all: [{ utc_hours: { lt: "10:00" } }] }] })).toBe(true)
  })

  test("ignores other conditions", () => {
    expect(hasTimeCondition({ service_tier: { equals: "flex" } })).toBe(false)
    expect(hasTimeCondition({ holiday: { equals: "CN" } })).toBe(false)
    expect(hasTimeCondition({ date: { gte: "2026-12-01" } })).toBe(false)
  })
})

describe("extractRules", () => {
  test("keeps only time-conditioned multipliers", () => {
    const rules = extractRules(body)
    expect(rules).toHaveLength(1)
    expect(rules[0]).toMatchObject({
      providerID: "opencode-go",
      modelID: "deepseek-v4.1-flash",
    })
    expect(rules[0]!.multipliers).toHaveLength(1)
    expect(rules[0]).not.toHaveProperty("cacheTtlMs")
  })

  test("survives a malformed catalog", () => {
    expect(extractRules("nope")).toEqual([])
    expect(extractRules({ p: 42 })).toEqual([])
  })
})

describe("fetchRules", () => {
  test("decodes a response through the Effect HTTP client", async () => {
    const fake = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
    const rules = await Effect.runPromise(
      fetchRules({ source: "https://example.test/catalog.json", userAgent: "test" }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fake),
      ),
    )
    expect(rules).toHaveLength(1)
  })

  test("times out a stalled response body", async () => {
    const stalled = new ReadableStream({ start() {} })
    const fake = (async () => new Response(stalled, { status: 200 })) as unknown as typeof fetch
    const exit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fiber = yield* fetchRules({
            source: "https://example.test/catalog.json",
            userAgent: "test",
          }).pipe(Effect.provideService(FetchHttpClient.Fetch, fake), Effect.forkScoped)
          yield* TestClock.adjust("21 seconds")
          return yield* Fiber.await(fiber)
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(Exit.isFailure(exit)).toBe(true)
  })

  test("fails on an error status", async () => {
    const fake = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch
    const failed = Effect.runPromise(
      fetchRules({ source: "https://example.test/catalog.json", userAgent: "test" }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fake),
      ),
    )
    await expect(failed).rejects.toThrow("503")
  })
})

describe("catalogSource", () => {
  test("uses the default unless a catalogUrl option is set", () => {
    expect(catalogSource({})).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "" })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: 1 })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "   " })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "file:///etc/passwd" })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "ftp://example.test/catalog.json" })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "not a url" })).toBe(CATALOG_URL)
    expect(catalogSource({ catalogUrl: "http://127.0.0.1:8080/catalog.json" })).toBe(
      "http://127.0.0.1:8080/catalog.json",
    )
  })
})
