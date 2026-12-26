/** 가입 관리 API 클라이언트 — 읽기는 꼴이 틀리면 통째로 실패, 바꾸기는 한 번만 보내고 답을 확신할 수 없으면 unknown. */
import { describe, expect, it, vi } from "vitest";
import { createAccountAdminClient, isAccountAdminConfigured } from "@/features/accounts/lib/account-admin-client";
import { ACCOUNT_SECRET_HEADER, FAKE_ACCOUNT_ADMIN_SECRET, accountRow } from "@/features/accounts/lib/accounts-test-fakes";
import { bodyCutResponse, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import { FAKE_BACKEND_URL, createTimerTimeoutSignal, hangUntilAborted, jsonBody, okValue } from "@/shared/lib/upstream-test-fakes";

const LIST = { accounts: [accountRow()], pending_count: 1, pending_limit: 50, login_available: true, truncated: false };

function clientOf(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => respond(url, init));
  return { fetch, client: createAccountAdminClient({ baseUrl: `${FAKE_BACKEND_URL}/`, secret: FAKE_ACCOUNT_ADMIN_SECRET, fetch }) };
}
const listOf = (data: unknown) => clientOf(() => jsonBody({ success: true, data })).client.list();

describe("list", () => {
  it("아는 칸만 옮긴다 · 신청 · 거절의 마지막 로그인은 옮기지 않는다", async () => {
    const accounts = [accountRow({ github_login: null }), accountRow({ id: 2, status: "rejected" }), accountRow({ id: 3, status: "approved", last_login_at: "2026-12-25T03:00:00Z" }), accountRow({ id: 4, status: "suspended", last_login_at: "2026-12-25T04:00:00Z" })];
    const list = okValue(await listOf({ ...LIST, accounts, secret: "x" }));
    expect(list.accounts.map((account) => account.lastLoginAt)).toEqual([null, null, "2026-12-25T03:00:00Z", "2026-12-25T04:00:00Z"]);
    expect(list).not.toHaveProperty("secret");
    expect(list.accounts[0]).toEqual({
      id: 11, githubId: 900011, githubLogin: null, status: "pending", appliedAt: "2026-12-25T01:00:00Z", statusChangedAt: null, lastLoginAt: null, allowedByConfiguration: false,
    });
  });

  it.each([
    ["accounts 없음", { ...LIST, accounts: undefined }],
    ["모르는 상태", { ...LIST, accounts: [{ ...accountRow(), status: "banned" }] }],
    ["허용 칸 없음", { ...LIST, accounts: [{ ...accountRow(), allowed_by_configuration: undefined }] }],
    ["번호가 글", { ...LIST, accounts: [{ ...accountRow(), id: "11" }] }],
    ["상한이 음수", { ...LIST, pending_limit: -1 }],
    ["login_available 없음", { ...LIST, login_available: undefined }],
  ])("%s → 전체가 unparseable(빈 목록으로 메우지 않는다)", async (_label, data) => {
    expect(await listOf(data)).toMatchObject({ ok: false, reason: "unparseable" });
  });

  it.each([[401, "unauthorized"], [503, "unavailable"], [404, "bad_status"]])("HTTP %i → %s", async (status, reason) => {
    expect(await clientOf(() => jsonBody({ success: false }, status)).client.list()).toMatchObject({ ok: false, reason });
  });
});

describe("바꾸기 — 한 번만 보낸다", () => {
  it("상태 바꾸기 — POST …/{id}/status 몸 {from,to} · 비밀값은 머리글로만", async () => {
    const { fetch, client } = clientOf(() => jsonBody({ success: true, data: { account: accountRow({ status: "approved" }) } }));
    expect(await client.changeStatus(11, "pending", "approved")).toEqual({ kind: "done" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${FAKE_BACKEND_URL}/internal/accounts/11/status`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ from: "pending", to: "approved" });
    const headers = new Headers(init.headers);
    expect(headers.get(ACCOUNT_SECRET_HEADER)).toBe(FAKE_ACCOUNT_ADMIN_SECRET);
    expect(headers.get("x-caller-service")).toBe("admin");
    expect(headers.get("content-type")).toBe("application/json");
    expect(init.redirect).toBe("manual");
  });

  it("삭제 — DELETE …/{id}?from= · 몸 없음", async () => {
    const { fetch, client } = clientOf(() => jsonBody({ success: true, data: { deleted: true } }));
    expect(await client.remove(11, "rejected")).toEqual({ kind: "done" });
    expect(fetch.mock.calls[0][0]).toBe(`${FAKE_BACKEND_URL}/internal/accounts/11?from=rejected`);
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: "DELETE", body: undefined });
  });

  it.each([
    [400, "invalid_request", "invalid_request"], [401, "unauthorized", "unauthorized"], [404, "account_not_found", "account_not_found"],
    [409, "allowed_by_configuration", "allowed_by_configuration"], [409, "status_changed", "status_changed"], [422, "transition_not_allowed", "transition_not_allowed"],
    [404, "status_changed", "unexpected"], [404, "not_found", "unexpected"], [302, "x", "unexpected"],
  ])("HTTP %i %s → 거절 %s", async (status, code, expected) => {
    const { fetch, client } = clientOf(() => jsonBody({ success: false, error: { code } }, status));
    expect(await client.changeStatus(11, "pending", "approved")).toEqual({ kind: "rejected", code: expected, status });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["연결 실패", () => Promise.reject(undiciFetchFailure("ECONNREFUSED"))],
    ["보낸 뒤 끊김", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
    ["본문이 끊김", () => bodyCutResponse(200)],
    ["503", () => jsonBody({ success: false, error: { code: "storage_unavailable" } }, 503)],
    ["200 인데 다른 계정", () => jsonBody({ success: true, data: { account: accountRow({ id: 12, status: "approved" }) } })],
    ["200 인데 상태가 그대로", () => jsonBody({ success: true, data: { account: accountRow() } })],
    ["200 인데 꼴이 틀림", () => jsonBody({ success: true, data: {} })],
  ] as [string, () => Response | Promise<Response>][])("%s → unknown · 다시 보내지 않는다", async (_label, respond) => {
    const { fetch, client } = clientOf(respond);
    expect(await client.changeStatus(11, "pending", "approved")).toMatchObject({ kind: "unknown" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("답이 오지 않으면 10초에 끊고 unknown", async () => {
    vi.useFakeTimers();
    try {
      const timeout = createTimerTimeoutSignal();
      const client = createAccountAdminClient({
        baseUrl: FAKE_BACKEND_URL, secret: FAKE_ACCOUNT_ADMIN_SECRET, timeoutSignal: timeout.factory, fetch: (_url, init) => hangUntilAborted(init),
      });
      const result = client.remove(11, "pending");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toEqual({ kind: "unknown" });
      expect(timeout.requestedMilliseconds).toEqual([10_000]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isAccountAdminConfigured", () => {
  it.each([
    [FAKE_BACKEND_URL, FAKE_ACCOUNT_ADMIN_SECRET, true], [FAKE_BACKEND_URL, "", false], ["backend:8080", FAKE_ACCOUNT_ADMIN_SECRET, false],
    [FAKE_BACKEND_URL, "머리글로-실을-수-없는-글자", false],
  ])("%s · %s → %s", (baseUrl, secret, expected) => {
    expect(isAccountAdminConfigured(baseUrl, secret)).toBe(expected);
  });
});
