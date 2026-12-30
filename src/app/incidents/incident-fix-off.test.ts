/** 수정 제안의 켜고 끔 — 꺼진 설정에서 분석 화면과 요청이 지금과 같은가, 켜지면 어디에 링크가 생기는가, 설정의 이름이 빠짐없이 올랐는가(구현을 보지 않고 계약에서 썼다).
 * 분석 화면의 글(__snapshots__/incident-analysis-without-fix.html)은 이 기능이 없던 때에 떴다 — 이 기능 때문에 갱신하지 않는다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => false }));
vi.mock("next/headers", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextHeadersMock());
vi.mock("next/navigation", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextNavigationMock());
vi.mock("ioredis", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).ioredisMock());

import IncidentAnalysisPage from "@/app/incidents/analysis/page";
import { SHARED_FAKE_REDIS_STATE } from "@/features/incident-analysis/lib/analysis-test-fakes";
import { resetIncidentAnalysisService } from "@/features/incident-analysis/server/incident-analysis";
import {
  APP_SETTING_NAMES, BACKEND_ERRORS, FAKE_FIX_APP_KEY, LLM_DEPLOY, LLM_DEPLOY_FAILED_AT, LLM_ERRORS, LLM_MONITOR, expectNoSecret, fixLogs, fixRedisWrites, github, postStart, renderFixPage,
  renderPreview, renderToHtml, runner, seedAnalysis, setUpBench, sourceCalls, sources, startFormOf, tearDownBench, textOf, wellFormedToken,
} from "@/features/incident-fix/lib/incident-fix-screen-test-fakes";
import { MINUTE, NOW, iso } from "@/features/incidents/lib/incidents-test-fakes";

beforeAll(() => runner.listen());
afterAll(() => runner.close());
beforeEach(() => { setUpBench(); resetIncidentAnalysisService(); });
afterEach(() => tearDownBench());

const FIX_LINK = /<a\b[^>]*href="\/incidents\/fix\?incident=errors%3Allm"[^>]*>[^<]*수정하기/;

async function renderAnalysis(incidentId = LLM_ERRORS): Promise<string> {
  const html = await renderToHtml(await IncidentAnalysisPage({ searchParams: Promise.resolve({ incident: incidentId }) }));
  return /<main\b[\s\S]*<\/main>/.exec(html)![0].replace(/\b(_[A-Za-z]+)_[0-9a-f]{6}\b/g, "$1");   // 시험 도구가 경로로 붙이는 꼬리는 뗀다
}

describe("꺼진 설정 — 분석 화면은 지금과 같다", () => {
  it.each([["비어 있음", ""], ["모르는 값", "on"], ["대소문자가 다름", "Propose"]])("FIX_MODE 가 %s — 글자까지 같고 부르는 것도 같다", async (_label, mode) => {
    vi.stubEnv("FIX_MODE", mode);
    seedAnalysis({ requestId: "adm-golden" });
    await expect(await renderAnalysis()).toMatchFileSnapshot("./__snapshots__/incident-analysis-without-fix.html");
    expect(sourceCalls().sort()).toEqual(["/deploys", "/logs", "/metrics/latest", "/monitors"]);
    expect(SHARED_FAKE_REDIS_STATE.commands.map((command) => command.split(" ")[0])).toEqual(["lrange", "get"]);
    expect(github.current.calls).toEqual([]);
  });
});

describe("꺼진 설정 — 수정 제안의 화면과 요청", () => {
  it.each<[string, Record<string, string>, string]>([
    ["FIX_MODE 가 비어 있음", { FIX_MODE: "" }, "FIX_MODE"],
    ["FIX_MODE 가 모르는 값", { FIX_MODE: "fake-unknown-mode" }, "FIX_MODE"],
    ["실행 자리의 주소가 없음", { CLAUDE_RUNNER_URL: "" }, "CLAUDE_RUNNER_URL"],
    ["실행 자리의 비밀값이 없음", { CLAUDE_RUNNER_SECRET: "" }, "CLAUDE_RUNNER_SECRET"],
    ["저장소가 없음", { LOG_REDIS_URL: "" }, "LOG_REDIS_URL"],
  ])("%s — 화면은 빠진 이름을 말하고, 보내면 503 이며 아무것도 부르지 않는다", async (_label, settings, name) => {
    seedAnalysis();
    for (const [setting, value] of Object.entries(settings)) vi.stubEnv(setting, value);
    const html = await renderPreview();
    expect(startFormOf(html)).toBeNull();
    expect(textOf(html)).toContain(name);
    expect(html).not.toContain("fake-unknown-mode");
    const response = await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() });
    expect(response.status).toBe(503);
    expect(fixLogs("not_configured").map(({ level }) => level)).toEqual(["warning"]);
    expect(github.current.calls).toEqual([]);
    expect(runner.calls).toEqual([]);
    expect(fixRedisWrites()).toEqual([]);
    for (const text of [html, await response.text()]) expectNoSecret(text, "꺼진 화면");
  });

  it("꺼져 있어도 출처 · 세션 · 꼴의 거절이 먼저다", async () => {
    vi.stubEnv("FIX_MODE", "");
    expect((await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() }, { origin: null })).status).toBe(403);
    expect((await postStart({ incident: LLM_ERRORS, preview: "fp1.x" })).status).toBe(400);
  });
});

describe("켜진 설정 — 분석 화면의 링크", () => {
  it("가장 최근 분석이 성공했고 대상이 맞으면 \"수정하기\" 링크가 있다", async () => {
    seedAnalysis();
    expect(await renderAnalysis()).toMatch(FIX_LINK);
    expect(github.current.calls).toEqual([]);
    expect(runner.calls).toEqual([]);
  });

  it("배포 실패 문제에도 있다", async () => {
    seedAnalysis({ incidentId: LLM_DEPLOY, since: iso(LLM_DEPLOY_FAILED_AT) });
    expect(await renderAnalysis(LLM_DEPLOY)).toContain(`href="/incidents/fix?incident=${encodeURIComponent(LLM_DEPLOY)}"`);
  });

  it.each<[string, () => string]>([
    ["분석이 없음", () => LLM_ERRORS],
    ["가장 최근 분석이 실패", () => { seedAnalysis(); seedAnalysis({ state: "failed", startedAt: NOW - MINUTE }); return LLM_ERRORS; }],
    ["프로필이 없는 서비스", () => { sources.errorServices = ["backend"]; seedAnalysis({ incidentId: BACKEND_ERRORS }); return BACKEND_ERRORS; }],
    ["지원하지 않는 종류", () => { seedAnalysis({ incidentId: LLM_MONITOR, since: iso(NOW - 20 * MINUTE) }); return LLM_MONITOR; }],
  ])("%s 이면 링크가 없다", async (_label, prepare) => {
    expect(await renderAnalysis(prepare())).not.toContain("/incidents/fix");
  });

  it("미리보기와 결과 화면은 GitHub 에 쓰지 않는다", async () => {
    vi.stubEnv("FIX_GITHUB_PRIVATE_KEY_BASE64", FAKE_FIX_APP_KEY);
    seedAnalysis();
    for (const html of [await renderFixPage(), await renderPreview()]) expectNoSecret(html, "화면");
    expect(github.current.calls.length).toBeGreaterThan(0);   // 쓰기나 모르는 경로는 시험대가 끝에서 잡는다
  });
});

describe("설정의 이름이 오른 곳", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

  it.each(["FIX_MODE", ...APP_SETTING_NAMES])("%s — compose · 예시 · 번들 검사", (name) => {
    expect(read("docker-compose.yml")).toMatch(new RegExp(`^\\s+${name}: \\$\\{${name}:-\\}`, "m"));
    expect(read(".env.example")).toMatch(new RegExp(`^${name}=\\s*$`, "m"));
    const script = read("scripts/check-client-bundle.sh");
    expect(/FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(script)![1].split("\n")).toContain(name);
    expect(/VALUE_NAMES='([^']*)'/.exec(script)![1].split(" ").includes(name)).toBe(name !== "FIX_MODE");   // 값이 흔한 낱말이라 이름만 본다
  });

  it("번들 검사가 테스트용 App 키의 표지를 찾는다", () => {
    expect(/FORBIDDEN_PATTERNS='([\s\S]*?)'/.exec(read("scripts/check-client-bundle.sh"))![1].split("\n")).toContain("fake-fix-app-key-marker");
  });
});
