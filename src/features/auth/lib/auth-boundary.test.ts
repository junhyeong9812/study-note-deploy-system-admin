import { describe, expect, it } from "vitest";
import { LOGIN_PATH, classifyPath, unauthenticatedAction } from "@/features/auth/lib/auth-boundary";
import { routesFromAppDirectory } from "@/features/auth/lib/test-fakes";

describe("classifyPath — 허용 목록", () => {
  it.each(["/login", "/api/auth/login", "/api/health", "/favicon.ico", "/_next/static/chunks/main-abc123.js", "/_next/static/css/app.css"])(
    "%s → public", (pathname) => {
      expect(classifyPath(pathname)).toBe("public");
    });
});

describe("classifyPath — 기본 거절(허용 목록에 없는 모든 경로)", () => {
  it.each([
    "/", "/deploys", "/logs", "/status", "/login-attempts",
    "/api/auth/logout", "/api/deploys", "/api/logs", "/api/status", "/api/login-attempts",
    "/resources", "/api/resources",
    "/incidents", "/api/incidents", "/incidents/analysis", "/api/incidents/analysis",
    "/visits", "/api/visits",
    "/deploys/versions", "/api/deploys/versions",
    "/deploys/redeploy", "/api/deploys/redeploy",
    "/claude-usage", "/api/claude-usage", "/api/claude-usage/limits",
    "/owner-mark", "/api/owner-mark", "/api/owner-mark/clear",
    "/alert-settings", "/api/alert-settings", "/api/alert-settings/test-send",
    "/api/alert-settings/monitors/add", "/api/alert-settings/monitors/edit", "/api/alert-settings/monitors/remove", "/api/alert-settings/revisions/restore",
    "/accounts", "/api/accounts", "/api/accounts/change",
    "/trace", "/api/trace",
    "/traffic", "/api/traffic/stream",
    // 허용 경로와 비슷한 이름
    "/loginx", "/login/", "/login/extra", "/Login", "/api/auth/login/extra", "/api/auth/loginx",
    "/api/health/dependencies", "/api/healthz", "/api/HEALTH", "/favicon.ico.map",
    "/_next/data/build-id/page.json", "/_next/image", "/_next/static", "/_next/staticx/a.js",
    // 접두 장난
    "/api/health/../deploys", "//api/deploys", "/%2e%2e/api/deploys",
    // 임의의 새 경로
    "/brand-new-screen-7f3a", "/api/brand-new-data-7f3a", "/zzz/yyy/xxx", "",
  ])("%j → session_required", (pathname) => {
    expect(classifyPath(pathname)).toBe("session_required");
  });
});

describe("unauthenticatedAction", () => {
  it.each(["/", "/deploys", "/brand-new-screen-7f3a", "/apiish"])("화면 %s → 로그인으로 이동", (pathname) => {
    expect(unauthenticatedAction(pathname)).toEqual({ kind: "redirect", location: LOGIN_PATH });
  });

  it.each(["/api/deploys", "/api/auth/logout", "/api/brand-new-data-7f3a", "/api/"])("데이터 %s → 401", (pathname) => {
    expect(unauthenticatedAction(pathname)).toEqual({ kind: "unauthorized", status: 401 });
  });
});

describe("src/app 의 실제 경로 전수", () => {
  const routes = routesFromAppDirectory();
  const publicPaths = new Set(["/login", "/api/auth/login", "/api/health"]);

  it("허용 목록 밖의 모든 page · route 는 session_required", () => {
    expect(routes.length).toBeGreaterThan(0);   // 경로를 하나도 못 찾으면 빈 검사로 통과하지 않는다
    for (const route of routes) {
      if (publicPaths.has(route.path)) continue;
      expect(classifyPath(route.path), route.path).toBe("session_required");
    }
  });

  it("허용 목록에 있는 경로는 실제로 있고, 그 밖의 public 판정 경로는 없다", () => {
    const paths = new Set(routes.map((route) => route.path));
    expect(paths.has("/login")).toBe(true);
    expect(paths.has("/api/auth/login")).toBe(true);
    expect(paths.has("/api/health")).toBe(true);
    expect(paths.has("/api/auth/logout")).toBe(true);
    const unexpectedPublic = routes.filter((route) => !publicPaths.has(route.path) && classifyPath(route.path) === "public");
    expect(unexpectedPublic).toEqual([]);
  });

  it("데이터 경로(route.ts)는 /api/ 아래에만 있다(세션 없음 → 401 규칙이 닿게)", () => {
    expect(routes.some((entry) => entry.kind === "route")).toBe(true);
    for (const route of routes.filter((entry) => entry.kind === "route")) {
      expect(route.path.startsWith("/api/"), route.path).toBe(true);
    }
  });
});

describe("classifyPath — 정적 자산 접두 뒤의 상위 이동·인코딩(구현 task 추가 사례)", () => {
  it.each([
    "/_next/static/../../api/deploys", "/_next/static/./x/../../deploys", "/_next/static/%2e%2e/%2e%2e/api/deploys",
    "/_next/static//api/deploys", "/_next/static/..\\..\\api", "/_next/static/..",
  ])("%j → session_required", (pathname) => {
    expect(classifyPath(pathname)).toBe("session_required");
  });
});
