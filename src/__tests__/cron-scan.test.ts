import { beforeEach, describe, expect, it, vi } from "vitest";

type JobRow = { organization_id: string; site_id: string; idempotency_key?: string | null };

const store = vi.hoisted(() => ({ jobs: [] as unknown[], sites: [] as unknown[] }));

// In-memory stand-in with the same unique rule as background_jobs_idem_key:
// (organization_id, idempotency_key) where idempotency_key is not null.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) =>
      table === "sites"
        ? { select: () => ({ in: async () => ({ data: store.sites, error: null }) }) }
        : {
            insert: async (row: JobRow) => {
              const taken = (store.jobs as JobRow[]).some(
                (job) =>
                  row.idempotency_key != null &&
                  job.organization_id === row.organization_id &&
                  job.idempotency_key === row.idempotency_key,
              );
              if (taken) return { error: { code: "23505", message: "duplicate key" } };
              store.jobs.push(row);
              return { error: null };
            },
          },
  }),
}));

import { Route } from "@/routes/api/public/cron/scan";

type Handler = (ctx: { request: Request }) => Promise<Response>;
const post = (Route.options as unknown as { server: { handlers: { POST: Handler } } }).server
  .handlers.POST;
const call = (apikey?: string) =>
  post({
    request: new Request("https://example.test/api/public/cron/scan", {
      method: "POST",
      headers: apikey ? { apikey } : {},
    }),
  });

describe("scan cron route", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T05:00:00Z"));
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "public-test-value");
    vi.stubEnv("SUPABASE_URL", "https://example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-test-value");
    store.jobs = [];
    store.sites = [
      {
        id: "site-a",
        organization_id: "org-1",
        owner_id: "user-1",
        name: "A",
        status: "connected",
      },
      {
        id: "site-b",
        organization_id: "org-1",
        owner_id: "user-1",
        name: "B",
        status: "connected",
      },
    ];
    return () => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    };
  });

  it("refuses a call without the key and queues nothing", async () => {
    expect((await call()).status).toBe(401);
    expect(store.jobs).toHaveLength(0);
  });

  it("queues each site once a day, however often it is called", async () => {
    expect(await (await call("public-test-value")).json()).toEqual({
      ok: true,
      queued: 2,
      reused: 0,
      total: 2,
    });
    expect(await (await call("public-test-value")).json()).toEqual({
      ok: true,
      queued: 0,
      reused: 2,
      total: 2,
    });
    expect(store.jobs).toHaveLength(2);
  });

  it("queues again on the next day", async () => {
    await call("public-test-value");
    vi.setSystemTime(new Date("2027-01-02T05:00:00Z"));
    await call("public-test-value");
    expect(store.jobs).toHaveLength(4);
  });
});
