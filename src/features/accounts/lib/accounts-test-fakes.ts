/** 테스트 전용 — 가입 관리 API 를 가진 가짜 backend. 바꾸기는 실제로 목록을 바꾸고(두 번 보내면 두 번 바뀐다), respond 로 답을 갈아 끼운다. */
import { FAKE_BACKEND_URL, jsonBody } from "@/shared/lib/upstream-test-fakes";

export const FAKE_ACCOUNT_ADMIN_SECRET = "fake-account-admin-secret-marker-c29-0000";
export const ACCOUNT_SECRET_HEADER = "x-account-admin-secret";

export interface FakeAccountRow {
  id: number;
  github_id: number;
  github_login: string | null;
  status: string;
  applied_at: string;
  status_changed_at: string | null;
  last_login_at: string;
  allowed_by_configuration: boolean;
}

export function accountRow(overrides: Partial<FakeAccountRow> = {}): FakeAccountRow {
  return {
    id: 11, github_id: 900011, github_login: "octo-pending", status: "pending", applied_at: "2026-12-25T01:00:00Z", status_changed_at: null,
    last_login_at: "2026-12-25T01:00:00Z", allowed_by_configuration: false, ...overrides,
  };
}

export const PENDING = 11;
export const APPROVED = 12;
export const REJECTED = 13;
export const SUSPENDED = 14;
export const CONFIGURED = 15;

export function defaultAccountRows(): FakeAccountRow[] {
  return [
    accountRow(),
    accountRow({ id: APPROVED, github_id: 900012, github_login: "octo-approved", status: "approved", status_changed_at: "2026-12-24T02:00:00Z", last_login_at: "2026-12-25T03:00:00Z" }),
    accountRow({ id: REJECTED, github_id: 900013, github_login: "octo-rejected", status: "rejected", status_changed_at: "2026-12-23T02:00:00Z" }),
    accountRow({ id: SUSPENDED, github_id: 900014, github_login: "octo-suspended", status: "suspended", status_changed_at: "2026-12-22T02:00:00Z", last_login_at: "2026-12-21T03:00:00Z" }),
    accountRow({ id: CONFIGURED, github_id: 900015, github_login: "octo-owner", allowed_by_configuration: true }),
  ];
}

/** 로그인이 꺼진 backend — 허용 목록을 읽지 못해 모든 계정을 allowed_by_configuration 으로 낸다. */
export function turnLoginOff(backend: FakeAccountBackend) {
  backend.list.login_available = false;
  for (const row of backend.rows) row.allowed_by_configuration = true;
}

export interface RecordedAccountCall { method: string; path: string; headers: Headers; body: unknown }

export interface FakeAccountBackend {
  rows: FakeAccountRow[];
  list: Record<string, unknown>;
  calls: RecordedAccountCall[];
  /** GET 이 아닌 호출 */
  changes(): RecordedAccountCall[];
  /** 끼우면 그 호출은 이 답(던지면 실패) */
  respond: ((method: string, path: string) => Response | null) | null;
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

export function createFakeAccountBackend(): FakeAccountBackend {
  const backend: FakeAccountBackend = {
    rows: defaultAccountRows(),
    list: { pending_count: 1, pending_limit: 50, login_available: true, truncated: false },
    calls: [],
    changes: () => backend.calls.filter((call) => call.method !== "GET"),
    respond: null,
    async fetch(input, init = {}) {
      const url = new URL(String(input));
      if (url.origin !== new URL(FAKE_BACKEND_URL).origin) throw new Error(`unexpected upstream ${url.hostname}`);
      const method = (init.method ?? "GET").toUpperCase();
      const path = `${url.pathname}${url.search}`;
      const body: unknown = init.body ? JSON.parse(String(init.body)) : null;
      backend.calls.push({ method, path, headers: new Headers(init.headers), body });
      const replaced = backend.respond?.(method, path) ?? null;
      if (replaced !== null) return replaced;
      if (method === "GET") return jsonBody({ success: true, data: { accounts: backend.rows, ...backend.list } });
      const row = backend.rows.find((each) => each.id === Number(url.pathname.split("/")[3]));
      if (row === undefined) return jsonBody({ success: false, error: { code: "account_not_found" } }, 404);
      if (method === "DELETE") {
        backend.rows = backend.rows.filter((each) => each !== row);
        return jsonBody({ success: true, data: { deleted: true } });
      }
      row.status = (body as { to: string }).to;
      row.status_changed_at = "2026-12-26T00:00:00Z";
      return jsonBody({ success: true, data: { account: row } });
    },
  };
  return backend;
}
