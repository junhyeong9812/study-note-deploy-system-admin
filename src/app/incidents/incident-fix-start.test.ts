/** 수정 제안의 만들기 — `GET /incidents/fix?…&preview=1` 의 폼과 `POST /api/incidents/fix` 를 바깥에서 본다(구현을 보지 않고 계약에서 썼다).
 * 요청의 차례: 출처 → 세션 → 본문과 식별자의 꼴 → 서명 값의 꼴 · 시각 → 요청할 수 있는가 → 글을 다시 만들어 서명 → 한 번만 → 잠금 · 기록 → 303.
 * 앞 단계가 거절하면 뒤 단계의 호출이 없다. 결과는 가짜 Redis 의 기록과 로그 줄로 본다. */
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => false }));
vi.mock("next/headers", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextHeadersMock());
vi.mock("next/navigation", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextNavigationMock());
vi.mock("ioredis", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).ioredisMock());

import { FAKE_ADMIN_ID } from "@/features/auth/lib/test-fakes";
import { logQueueOnShutdown } from "@/features/auth/server/shutdown-logging";
import { CLAUDE_CALL_SECRET_HEADER, FAKE_CLAUDE_RUNNER_CALL_SECRET, FAKE_TOKENS, SHARED_FAKE_REDIS_STATE, everythingStored } from "@/features/incident-analysis/lib/analysis-test-fakes";
import { buildFixPrompt } from "@/features/incident-fix/lib/fix-prompt";
import { readFixPreviewToken } from "@/features/incident-fix/lib/fix-tokens";
import { API_PATH, CHAT_PATH, LLM_READABLE_PATHS, VALIDATE_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";
import {
  BACKEND_ERRORS, CAUSE_MARK, EDIT_MARK, EVIDENCE_MARK, FAKE_GITHUB_TOKEN, FIX_LOCK_MILLISECONDS, FIX_RETENTION_MILLISECONDS, HASH, LLM_DEPLOY, LLM_DEPLOY_FAILED_AT, LLM_ERRORS, LLM_MONITOR,
  NEW_TEST_PATH, REASON_MARK, REMEDY_MARK, REPOSITORY_NAME, SAFE_TEST, TARGET_LINE, TEST_MARK, UNREADABLE_SOURCE_WORDS, answerWith, baseRepository, cookieJar, expectNoSecret, fixAnswer,
  fixKeys, fixLogs, fixRedisWrites, fixRoute, forgetProcess, generate, github, lockHolder, logLines, noFixAnswer, pinCheckDefinition, postStart, previewFields, rawEdit, redisFault,
  renderFixPage, renderPreview, runner, seedAnalysis, sendJson, setUpBench, sources, startFormOf, storedAttempts, tearDownBench, textOf, unescapeHtml, until, upstreamCallCount,
  wellFormedToken, whenGenerated, type RepositoryFile, type RunnerResponder,
} from "@/features/incident-fix/lib/incident-fix-screen-test-fakes";
import { HOUR, MINUTE, NOW, SECOND, iso } from "@/features/incidents/lib/incidents-test-fakes";
import { leakyErrorBody, textResponse } from "@/shared/lib/upstream-test-fakes";

beforeAll(() => runner.listen());
afterAll(() => runner.close());
beforeEach(() => { setUpBench(); });
afterEach(() => tearDownBench());

/** 거절 — 상태와 로그의 낱말. 실행 자리를 부르지 않고 아무것도 적지 않는다. */
async function expectRefused(response: Response, status: number, words: string | readonly string[]): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toMatch(/^text\/html/);
  const accepted = typeof words === "string" ? [words] : words;
  expect(accepted.some((word) => fixLogs(word).some(({ level }) => level === "warning")), `로그에 ${accepted.join(" | ")} 가 없다:\n${logLines().join("\n")}`).toBe(true);
  expect(runner.calls).toEqual([]);
  expect(fixRedisWrites()).toEqual([]);
  expectNoSecret(await response.text(), "거절 화면");
}

describe("미리보기 — 보낼 글을 그대로 보이고 아무것도 쓰지 않는다", () => {
  it("저장된 분석의 두 칸과 읽기 목록의 소스로 만든 글이 그대로 보이고, 폼은 문제와 서명 값만 싣는다", async () => {
    const analysis = seedAnalysis();
    const html = await renderPreview();
    const form = startFormOf(html);
    expect(form, "보내는 폼이 없다").not.toBeNull();
    expect(Object.keys(form!.fields).sort()).toEqual(["incident", "preview"]);
    expect(form!.fields.incident).toBe(LLM_ERRORS);
    const token = readFixPreviewToken(form!.fields.preview, NOW);
    expect(token).toMatchObject({ ok: true, baseCommit: github.current.main, analysisRequestId: analysis.requestId });
    const files = baseRepository();
    const expected = buildFixPrompt({
      cause: analysis.answer!.cause, remedy: analysis.answer!.remedy, testPath: NEW_TEST_PATH, boundary: (token as { boundary: string }).boundary,
      files: LLM_READABLE_PATHS.map((path) => ({ path, content: String(files[path].content) })),
    });
    expect(expected.ok).toBe(true);
    expect(unescapeHtml(html)).toContain((expected as { prompt: string }).prompt);
    expect(html).not.toContain(EVIDENCE_MARK);
    expect(runner.calls).toEqual([]);
    expect(fixRedisWrites()).toEqual([]);
    expectNoSecret(html, "미리보기");
  });

  it("표지는 열 때마다 다르다", async () => {
    seedAnalysis();
    const [first, second] = [await previewFields(), await previewFields()].map(({ preview }) => preview.split(".")[3]);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
  });

  it("읽기 목록의 파일만 내용을 읽는다 — ollama/.env · 심볼릭 링크 · 기존 테스트는 읽지 않는다", async () => {
    seedAnalysis();
    github.current.push(baseRepository({ "wrapper/src/app/link.py": { content: "../../../ollama/.env", mode: "120000" }, "wrapper/src/app/.secret.py": { content: "숨은 파일" } }));
    await previewFields();
    expect([...github.current.blobReads].sort()).toEqual([...LLM_READABLE_PATHS]);
    expect(github.current.maximumConcurrentBlobReads).toBeLessThanOrEqual(5);
  });

  it("한 번 읽은 내용은 다시 읽지 않는다 — 바뀐 파일만 새로 읽는다", async () => {
    seedAnalysis();
    await previewFields();
    const reads = github.current.blobReads.length;
    await previewFields();
    expect(github.current.blobReads).toHaveLength(reads);
    github.current.push(baseRepository({ [API_PATH]: { content: "# 바뀐 api\n" } }));
    await previewFields();
    expect(github.current.blobReads.slice(reads)).toEqual([API_PATH]);
  });

  it.each([["읽기 토큰이 있으면 싣는다", FAKE_GITHUB_TOKEN, `Bearer ${FAKE_GITHUB_TOKEN}`], ["없으면 자격 없이 읽는다", "", null]])("GitHub 의 머리글 — %s", async (_label, token, authorization) => {
    vi.stubEnv("GITHUB_TOKEN", token);
    seedAnalysis();
    await previewFields();
    expect(github.current.calls.length).toBeGreaterThan(0);
    for (const { headers, redirect } of github.current.calls) {
      expect(headers.get("authorization")).toBe(authorization);
      expect(headers.get("x-github-api-version")).toBe("2026-03-10");
      expect(headers.has("x-caller-service")).toBe(false);
      expect(redirect).toBe("manual");
    }
  });

  it("앞선 수정의 테스트가 기준에 있으면 다음 이름을 쓴다", async () => {
    seedAnalysis();
    github.current.push(baseRepository({ [NEW_TEST_PATH]: { content: "# 앞선 수정의 테스트\n" } }));
    expect(textOf(await renderPreview())).toContain(`이 파일은 ${NEW_TEST_PATH.replace(".py", "_2.py")} 에 놓인다`);
  });

  it("분석의 글에 든 HTML 은 글자로만 보인다", async () => {
    seedAnalysis({ cause: "<script>alert(1)</script><img src=x onerror=alert(2)>" });
    const html = await renderPreview();
    expect(html).not.toMatch(/<script|<img/);
    expect(textOf(html)).toContain("<script>alert(1)</script><img src=x onerror=alert(2)>");
  });

  it("세션이 없으면 로그인으로 보내고, 식별자의 꼴이 틀리면 아무것도 부르지 않는다", async () => {
    const html = await renderPreview("monitor:<script>");
    expect(html).not.toMatch(/<form|<script/);
    cookieJar.clear();
    await expect(renderPreview()).rejects.toThrow("redirect:/login");
    expect(upstreamCallCount()).toBe(0);
  });
});

describe("보내기 — 미리본 글을 용도 fix 로 한 번 보낸다", () => {
  it("303 뒤에 실행 자리가 받은 것은 세 칸뿐이고 글은 미리본 것과 같다", async () => {
    seedAnalysis();
    const html = await renderPreview();
    const response = await postStart(startFormOf(html)!.fields);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/incidents/fix?incident=errors%3Allm");
    await whenGenerated();
    expect(runner.calls).toHaveLength(1);
    const [call] = runner.calls;
    expect([call.method, call.path]).toEqual(["POST", "/runs"]);
    expect(Object.keys(call.body).sort()).toEqual(["prompt", "purpose", "request_id"]);
    expect(call.body.purpose).toBe("fix");
    expect(call.body.request_id).toMatch(/^fix-[A-Za-z0-9_-]{24}$/);
    expect(unescapeHtml(html)).toContain(String(call.body.prompt));
    expect(call.headers[CLAUDE_CALL_SECRET_HEADER]).toBe(FAKE_CLAUDE_RUNNER_CALL_SECRET);
    expect(JSON.stringify([call.headers, call.rawBody])).not.toContain(FAKE_GITHUB_TOKEN);
    expect(call.rawBody).not.toContain(EVIDENCE_MARK);
  });

  it("검사를 지난 답은 ready 로 남는다 — 저장된 칸과 열쇠와 수명이 계약과 같다", async () => {
    const analysis = seedAnalysis();
    const baseCommit = github.current.main;
    const attempt = await generate();
    expect(attempt).toEqual({
      version: 1, requestId: runner.calls[0].body.request_id, incidentId: LLM_ERRORS, incidentSince: null, requestedBy: `admin:${FAKE_ADMIN_ID}`,
      startedAt: iso(NOW), finishedAt: iso(NOW), durationMilliseconds: 0, service: "llm", baseCommit, testPath: NEW_TEST_PATH,
      analysis: { requestId: analysis.requestId, answer: analysis.answer }, prompt: runner.calls[0].body.prompt, state: "ready", failure: null, answer: fixAnswer(), upload: null,
    });
    const keys = fixKeys();
    expect(SHARED_FAKE_REDIS_STATE.strings.get(keys.attempt(attempt.requestId))!.expiresAt).toBe(NOW + FIX_RETENTION_MILLISECONDS);
    expect(SHARED_FAKE_REDIS_STATE.lists.get(keys.history)).toEqual({ items: [attempt.requestId], expiresAt: NOW + FIX_RETENTION_MILLISECONDS });
  });

  it("도는 동안 기록은 generating 이고 잠금은 그 시도의 것으로 420초다", async () => {
    seedAnalysis();
    runner.hold();
    expect((await postStart({ ...(await previewFields()) })).status).toBe(303);
    const [attempt] = storedAttempts();
    expect(attempt).toMatchObject({ state: "generating", finishedAt: null, durationMilliseconds: null, failure: null, answer: null, upload: null });
    expect(SHARED_FAKE_REDIS_STATE.strings.get(fixKeys().lock)).toEqual({ value: attempt.requestId, expiresAt: NOW + FIX_LOCK_MILLISECONDS });
  });

  it("미리본 뒤 main 이 움직여도 미리본 커밋의 글을 보낸다", async () => {
    seedAnalysis();
    const previewed = github.current.main;
    const fields = await previewFields();
    github.current.push(baseRepository({ [VALIDATE_PATH]: { content: "# 다른 내용\n" } }));
    expect((await postStart({ ...fields })).status).toBe(303);
    expect(await whenGenerated()).toMatchObject({ state: "ready", baseCommit: previewed });
    expect(runner.calls[0].body.prompt).toContain(TARGET_LINE);
  });

  it("실행 자리를 330초까지 기다린다 — 300초에 끝난 답도 받는다", async () => {
    const requested: number[] = [];
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => { requested.push(milliseconds); return originalTimeout(milliseconds); });
    const originalSetTimeout = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", Object.assign((handler: () => void, milliseconds?: number, ...rest: unknown[]) => {
      requested.push(milliseconds ?? 0);
      return originalSetTimeout(handler, milliseconds, ...rest);
    }, originalSetTimeout));
    seedAnalysis();
    await generate();
    const longWaits = requested.filter((milliseconds) => milliseconds > MINUTE);
    expect(new Set(longWaits)).toEqual(new Set([330_000]));
  });

  it("최근 다섯 건만 남기고 밀려난 시도의 기록은 지운다", async () => {
    seedAnalysis();
    const requestIds: string[] = [];
    for (let count = 0; count < 6; count += 1) requestIds.unshift((await generate()).requestId);
    expect(SHARED_FAKE_REDIS_STATE.lists.get(fixKeys().history)!.items).toEqual(requestIds.slice(0, 5));
    expect(SHARED_FAKE_REDIS_STATE.strings.has(fixKeys().attempt(requestIds[5]))).toBe(false);
  });

  it("GET 으로는 시작되지 않는다", async () => {
    const route = await fixRoute();
    expect(route.GET).toBeUndefined();
    expect(typeof route.POST).toBe("function");
  });

  it("배포 실패 문제도 받는다 — 언제부터가 같으면 24시간이 지난 분석도 그 발생의 것이다", async () => {
    seedAnalysis({ incidentId: LLM_DEPLOY, since: iso(LLM_DEPLOY_FAILED_AT), startedAt: LLM_DEPLOY_FAILED_AT + MINUTE });
    expect(await generate(undefined, LLM_DEPLOY)).toMatchObject({ state: "ready", incidentSince: iso(LLM_DEPLOY_FAILED_AT) });
  });
});

describe("출처 · 세션 · 본문 — 걸리면 바깥을 부르지 않는다", () => {
  it.each([["없음", null], ["다른 곳", "https://evil.example.test"]])("출처가 %s 이면 403", async (_label, origin) => {
    const response = await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() }, { origin });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, error: { code: "origin_rejected" } });
    expect(upstreamCallCount()).toBe(0);
  });

  it("세션이 없으면 401 이고, 출처가 먼저다", async () => {
    cookieJar.clear();
    const response = await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() });
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toMatch(/json/);
    expect((await postStart({}, { origin: null })).status).toBe(403);
    expect(upstreamCallCount()).toBe(0);
  });

  const fields = () => new URLSearchParams({ incident: LLM_ERRORS, preview: wellFormedToken() }).toString();
  it.each<[string, () => string, string?]>([
    ["JSON 본문", () => JSON.stringify({ incident: LLM_ERRORS }), "application/json"],
    ["빈 본문", () => ""],
    ["문제가 없음", () => `preview=${wellFormedToken()}`],
    ["서명 값이 없음", () => `incident=${LLM_ERRORS}`],
    ["문제가 둘", () => `${fields()}&incident=${LLM_ERRORS}`],
    ["서명 값이 둘", () => `${fields()}&preview=${wellFormedToken()}`],
    ["식별자의 꼴이 틀림", () => new URLSearchParams({ incident: "errors:<b>", preview: wellFormedToken() }).toString()],
    ["서명 값의 꼴이 틀림", () => new URLSearchParams({ incident: LLM_ERRORS, preview: "fp1.x" }).toString()],
    ["다른 용도의 서명 값", () => new URLSearchParams({ incident: LLM_ERRORS, preview: `fu1.${NOW}.${"A".repeat(43)}` }).toString()],
    ["기준 커밋의 꼴이 틀림", () => new URLSearchParams({ incident: LLM_ERRORS, preview: wellFormedToken({ baseCommit: "main" }) }).toString()],
    ["표지의 꼴이 틀림", () => new URLSearchParams({ incident: LLM_ERRORS, preview: wellFormedToken({ boundary: "0".repeat(31) }) }).toString()],
  ])("%s 이면 400 malformed", async (_label, body, contentType) => {
    await expectRefused(await postStart(body(), { contentType }), 400, "malformed");
    expect(upstreamCallCount()).toBe(0);
  });

  it("본문은 8KB 까지다 — 8,192바이트는 받고 8,193바이트는 400", async () => {
    seedAnalysis();
    const body = new URLSearchParams({ ...(await previewFields()) }).toString();
    const padded = (bytes: number) => body + "&".repeat(bytes - body.length);   // 빈 칸은 뜻이 없어 크기만 는다
    await expectRefused(await postStart(padded(8_193)), 400, "malformed");
    expect((await postStart(padded(8_192))).status).toBe(303);
    await whenGenerated();
  });

  it("미리보기는 10분 동안만 통한다 — 지나면 409 이고 아무것도 읽지 않는다", async () => {
    seedAnalysis();
    const fields = await previewFields();
    const calls = upstreamCallCount();
    vi.setSystemTime(NOW + 10 * MINUTE);
    await expectRefused(await postStart({ ...fields }), 409, "preview_expired");
    expect(upstreamCallCount()).toBe(calls);
    vi.setSystemTime(NOW + 10 * MINUTE - 1);
    expect((await postStart({ ...fields })).status).toBe(303);
    await whenGenerated();
  });
});

describe("요청할 수 있는가 — 걸리면 409 이고 미리보기에도 폼이 없다", () => {
  /** 준비 → 미리보기에 폼이 없음 → 꼴이 맞는 서명 값으로 보내도 거절. */
  async function expectBlocked(words: string | readonly string[], incidentId = LLM_ERRORS): Promise<string> {
    const html = await renderPreview(incidentId);
    expect(startFormOf(html), "보내는 폼이 있다").toBeNull();
    await expectRefused(await postStart({ incident: incidentId, preview: wellFormedToken() }), 409, words);
    return html;
  }

  it("닫힌 문제", async () => {
    seedAnalysis();
    sources.errorServices = [];
    await expectBlocked("closed");
    expect(github.current.calls).toEqual([]);
  });

  it("열려 있는지 확인하지 못한 문제", async () => {
    seedAnalysis();
    sources.logsStatus = 503;
    await expectBlocked("unchecked");
    expect(github.current.calls).toEqual([]);
  });

  it("오류 로그 · 배포 실패가 아닌 문제", async () => {
    seedAnalysis({ incidentId: LLM_MONITOR, since: iso(NOW - 20 * MINUTE) });
    await expectBlocked("kind_not_supported", LLM_MONITOR);
    expect(github.current.calls).toEqual([]);
  });

  it("프로필이 없는 서비스", async () => {
    sources.errorServices = ["backend"];
    seedAnalysis({ incidentId: BACKEND_ERRORS });
    await expectBlocked("service_not_supported", BACKEND_ERRORS);
    expect(github.current.calls).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["분석이 없음", () => undefined],
    ["가장 최근 분석이 실패", () => { seedAnalysis(); seedAnalysis({ state: "failed", startedAt: NOW - MINUTE }); }],
    ["가장 최근 분석이 도는 중", () => { seedAnalysis(); seedAnalysis({ state: "running", startedAt: NOW - MINUTE }); }],
  ])("%s", async (_label, prepare) => {
    prepare();
    await expectBlocked("no_analysis");
    expect(github.current.calls).toEqual([]);
  });

  it("옛 발생의 분석", async () => {
    seedAnalysis({ incidentId: LLM_DEPLOY, since: iso(LLM_DEPLOY_FAILED_AT - HOUR) });
    await expectBlocked("no_analysis", LLM_DEPLOY);
  });

  it("언제부터인지 모르는 문제는 24시간이 지난 분석을 받지 않는다", async () => {
    seedAnalysis({ startedAt: NOW - 24 * HOUR - SECOND });
    await expectBlocked("analysis_too_old");
    expect(github.current.calls).toEqual([]);
  });

  it("24시간이 되기 전의 분석은 받지만, 미리본 뒤 24시간을 넘기면 보내지 못한다", async () => {
    seedAnalysis({ startedAt: NOW - 24 * HOUR + MINUTE });
    const fields = await previewFields();
    vi.setSystemTime(NOW + 2 * MINUTE);
    await expectRefused(await postStart({ ...fields }), 409, "analysis_too_old");
  });

  it("그 문제의 열린 PR — 링크를 보인다", async () => {
    seedAnalysis();
    github.current.pulls = [{ number: 41, headRef: "fix/other" }, { number: 42, headRef: `fix/incident-${HASH}-0a1b2c3d` }];
    expect(await expectBlocked("open_pull_request")).toContain(`href="https://github.com/${REPOSITORY_NAME}/pull/42"`);
  });

  it("다른 저장소에서 온 같은 이름의 브랜치 · 다른 문제의 브랜치는 그 문제의 PR 이 아니다", async () => {
    seedAnalysis();
    github.current.pulls = [
      { number: 43, headRef: `fix/incident-${HASH}-0a1b2c3d`, headRepository: "someone/fork" }, { number: 44, headRef: "fix/incident-ffffffffffff-0a1b2c3d" },
      { number: 45, headRef: `fix/incident-${HASH}-0a1b2c3d`, state: "closed" },
    ];
    expect(await generate()).toMatchObject({ state: "ready" });
  });

  it("열린 PR 이 100개면 다 보지 못한 것이라 멈춘다", async () => {
    seedAnalysis();
    github.current.pulls = Array.from({ length: 100 }, (_unused, index) => ({ number: index + 1, headRef: `feature/${index}` }));
    await expectBlocked(UNREADABLE_SOURCE_WORDS);
  });

  it("새 테스트의 이름이 모두 찼음", async () => {
    seedAnalysis();
    const taken = Array.from({ length: 9 }, (_unused, index) => NEW_TEST_PATH.replace(".py", index === 0 ? ".py" : `_${index + 1}.py`));
    github.current.push(baseRepository(Object.fromEntries(taken.map((path) => [path, { content: `# ${path}\n` }]))));
    await expectBlocked("test_name_exhausted");
  });

  it("소스가 길어 6만 자를 넘음", async () => {
    seedAnalysis();
    github.current.push(baseRepository({ [CHAT_PATH]: { content: "x = 1\n".repeat(10_000) } }));
    await expectBlocked("source_too_long");
  });

  it.each<[string, Record<string, RepositoryFile>]>([
    ["UTF-8 이 아닌 파일", { [CHAT_PATH]: { content: Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]) } }],
    ["짝 없는 서로게이트를 바이트로 적은 파일", { [CHAT_PATH]: { content: Buffer.from([0x23, 0xed, 0xa0, 0x80, 0x0a]) } }],
  ])("%s", async (_label, changes) => {
    seedAnalysis();
    github.current.push(baseRepository(changes));
    await expectBlocked("source_unreadable");
  });

  const blobAnswer = (body: Record<string, unknown>) => (path: string) => (path.startsWith("/git/blobs/") ? textResponse(JSON.stringify(body)) : null);
  it.each<[string, (path: string) => Response | null]>([
    ["내용의 해시가 트리와 다름", blobAnswer({ encoding: "base64", content: Buffer.from("다른 내용").toString("base64"), size: 13 })],
    ["파일이 커서 내용을 싣지 않은 답", blobAnswer({ encoding: "none", content: "", size: 200_000_000 })],
  ])("%s", async (_label, respond) => {
    seedAnalysis();
    github.current.respond = respond;
    await expectBlocked("source_unreadable");
  });

  it("트리가 잘림", async () => {
    seedAnalysis();
    github.current.truncated = true;
    await expectBlocked(UNREADABLE_SOURCE_WORDS);
    expect(github.current.blobReads).toEqual([]);
  });

  it.each<[string, (path: string) => Response | null]>([
    ["GitHub 의 503", () => textResponse(leakyErrorBody(), 503)],
    ["GitHub 의 한도", () => new Response(leakyErrorBody(), { status: 403, headers: { "x-ratelimit-remaining": "0" } })],
    ["JSON 이 아닌 답", () => textResponse("<html>")],
    ["트리의 해시가 꼴이 아님", (path) => (path.startsWith("/git/commits/") ? textResponse(JSON.stringify({ sha: github.current.main, tree: { sha: "../main" } })) : null)],
    ["리다이렉트", () => new Response(null, { status: 302, headers: { location: "https://evil.example.test/" } })],
  ])("%s", async (_label, respond) => {
    seedAnalysis();
    github.current.respond = respond;
    expectNoSecret(await expectBlocked(UNREADABLE_SOURCE_WORDS), "미리보기");
  });
});

it("main 의 해시가 꼴이 아니면 미리보기를 만들지 않는다", async () => {
  seedAnalysis();
  github.current.respond = (path) => (path === "/git/ref/heads/main" ? textResponse(JSON.stringify({ object: { sha: "main", type: "commit" } })) : null);
  expect(startFormOf(await renderPreview())).toBeNull();
  expect(github.current.calls.some(({ path }) => path.startsWith("/git/commits/"))).toBe(false);
});

describe("검사의 정의 — 사람이 읽은 해시와 견준다", () => {
  const CHANGED = "검사의 정의가 바뀌었습니다";

  it("해시가 비어 있으면 propose 에서는 알리기만 하고 보낼 수 있다", async () => {
    seedAnalysis();
    expect(textOf(await renderPreview())).toContain(CHANGED);
    expect(await generate()).toMatchObject({ state: "ready" });
  });

  it("해시가 비어 있으면 pull_request 에서는 보내기를 막는다", async () => {
    vi.stubEnv("FIX_MODE", "pull_request");
    seedAnalysis();
    const html = await renderPreview();
    expect(textOf(html)).toContain(CHANGED);
    expect(startFormOf(html)).toBeNull();
    await expectRefused(await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() }), 409, "workflow_changed");
  });

  it("모두 같으면 알림이 없고 pull_request 에서도 만든다", async () => {
    vi.stubEnv("FIX_MODE", "pull_request");
    pinCheckDefinition();
    seedAnalysis();
    expect(textOf(await renderPreview())).not.toContain(CHANGED);
    expect(await generate()).toMatchObject({ state: "ready" });
  });

  it.each<[string, Record<string, RepositoryFile | null>]>([
    ["Dockerfile 의 내용이 다름", { "wrapper/Dockerfile": { content: "FROM scratch\n" } }],
    ["워크플로가 하나 더 있음", { ".github/workflows/extra.yml": { content: "on: push\n" } }],
    ["정해진 파일이 없음", { "wrapper/run_tests.py": null }],
  ])("%s 이면 pull_request 에서 막힌다", async (_label, changes) => {
    vi.stubEnv("FIX_MODE", "pull_request");
    pinCheckDefinition();
    seedAnalysis();
    github.current.push(baseRepository(changes));
    await expectRefused(await postStart({ incident: LLM_ERRORS, preview: wellFormedToken() }), 409, "workflow_changed");
  });
});

describe("서명 — 미리본 것과 다르면 409 stale_preview", () => {
  it.each<[string, (parts: string[]) => void]>([
    ["서명", (parts) => { parts[5] = "A".repeat(43); }],
    ["시각", (parts) => { parts[1] = String(NOW - 1); }],
    ["표지", (parts) => { parts[3] = "0".repeat(32); }],
    ["분석 ID", (parts) => { parts[4] = "adm-other"; }],
  ])("%s 을 바꿈", async (_label, change) => {
    seedAnalysis();
    const parts = (await previewFields()).preview.split(".");
    change(parts);
    await expectRefused(await postStart({ incident: LLM_ERRORS, preview: parts.join(".") }), 409, "stale_preview");
  });

  it("기준 커밋을 저장소의 다른 커밋으로 바꿈", async () => {
    seedAnalysis();
    const other = github.current.main;
    github.current.push(baseRepository());
    const parts = (await previewFields()).preview.split(".");
    parts[2] = other;
    await expectRefused(await postStart({ incident: LLM_ERRORS, preview: parts.join(".") }), 409, "stale_preview");
  });

  it("미리본 뒤 새 분석이 끝남", async () => {
    seedAnalysis();
    const fields = await previewFields();
    seedAnalysis({ startedAt: NOW - MINUTE, cause: "새 원인" });
    await expectRefused(await postStart({ ...fields }), 409, "stale_preview");
  });

  it("미리본 뒤 같은 분석의 글이 바뀜", async () => {
    seedAnalysis({ requestId: "adm-same" });
    const fields = await previewFields();
    seedAnalysis({ requestId: "adm-same", cause: "바뀐 원인" });
    await expectRefused(await postStart({ ...fields }), 409, "stale_preview");
  });

  it("다른 문제의 미리보기", async () => {
    seedAnalysis();
    seedAnalysis({ incidentId: LLM_DEPLOY, since: iso(LLM_DEPLOY_FAILED_AT) });
    const { preview } = await previewFields();
    await expectRefused(await postStart({ incident: LLM_DEPLOY, preview }), 409, "stale_preview");
  });

  it("다른 계정의 미리보기", async () => {
    seedAnalysis();
    const fields = await previewFields();
    vi.stubEnv("ADMIN_USER", "fake-other-admin");
    await expectRefused(await postStart({ ...fields }), 409, "stale_preview");
  });
});

describe("한 번만 · 잠금", () => {
  it("같은 값을 두 번 — 끝난 뒤에 다시 보내도 409 이고, 표시는 서명 값의 해시로 10분 남는다", async () => {
    seedAnalysis();
    const fields = await previewFields();
    expect((await postStart({ ...fields })).status).toBe(303);
    await whenGenerated();
    const again = await postStart({ ...fields });
    expect(again.status).toBe(409);
    expect(fixLogs("preview_used")).toHaveLength(1);
    expect(runner.calls).toHaveLength(1);
    const used = [...SHARED_FAKE_REDIS_STATE.strings].filter(([key]) => key.startsWith("incident-fix:v1:used:"));
    expect(used).toEqual([[`incident-fix:v1:used:${createHash("sha256").update(fields.preview).digest("hex")}`, { value: "1", expiresAt: NOW + 10 * MINUTE }]]);
  });

  it("같은 값이 겹친 두 요청 — 하나만 303 이고 실행 자리는 한 번", async () => {
    seedAnalysis();
    const fields = await previewFields();
    const responses = await Promise.all([postStart({ ...fields }), postStart({ ...fields })]);
    expect(responses.map(({ status }) => status).sort()).toEqual([303, 409]);
    await whenGenerated();
    expect(runner.calls).toHaveLength(1);
    expect(storedAttempts()).toHaveLength(1);
  });

  it("미리보기를 따로 연 두 탭이 겹침 — 둘 다 303 이고 실행 자리는 한 번", async () => {
    seedAnalysis();
    const [first, second] = [await previewFields(), await previewFields()];
    const release = runner.hold();
    const responses = await Promise.all([postStart({ ...first }), postStart({ ...second })]);
    expect(responses.map(({ status }) => status)).toEqual([303, 303]);
    await until(() => runner.calls.length > 0, "실행 자리를 부름");
    release();
    await whenGenerated();
    expect(runner.calls).toHaveLength(1);
    expect(storedAttempts()).toHaveLength(1);
  });

  it("올리기가 잡은 잠금이면 새로 만들지 않는다 — 잠금은 하나를 함께 쓴다", async () => {
    seedAnalysis();
    SHARED_FAKE_REDIS_STATE.strings.set(fixKeys().lock, { value: "fix-uploading", expiresAt: NOW + 3 * MINUTE });
    expect((await postStart({ ...(await previewFields()) })).status).toBe(409);   // 보일 기록이 없는데 화면으로 보내면 시작한 것처럼 보인다
    expect(fixLogs("lock_held")).toHaveLength(1);
    expect(runner.calls).toEqual([]);
    expect(storedAttempts()).toEqual([]);
    expect(lockHolder()).toBe("fix-uploading");
  });

  it("Redis 에 닿지 못하면 503 이고 부르지 않는다", async () => {
    seedAnalysis();
    const fields = await previewFields();
    redisFault.rejects = (_command, key) => key.startsWith("incident-fix:v1:used:");
    await expectRefused(await postStart({ ...fields }), 503, "store_unavailable");
  });

  it.each<[string, (command: string, key: string) => boolean]>([
    ["시도의 기록", (command, key) => command === "set" && key.includes(":attempt:")],
    ["목록", (command) => command === "lpush"],
  ])("잠금을 잡은 뒤 %s 을 적지 못하면 503 이고 잠금을 푼다", async (_label, rejects) => {
    seedAnalysis();
    const fields = await previewFields();
    redisFault.rejects = rejects;
    expect((await postStart({ ...fields })).status).toBe(503);
    expect(runner.calls).toEqual([]);
    expect(lockHolder()).toBeNull();
    redisFault.rejects = null;
    expect(await generate()).toMatchObject({ state: "ready" });
  });

  it("결과를 적지 못하면 error 로 알리고, 420초 뒤에는 끊김이라 다시 시작할 수 있다", async () => {
    seedAnalysis();
    const fields = await previewFields();
    redisFault.rejects = (command, key, value) => command === "set" && key.includes(":attempt:") && !value.includes('"generating"');
    expect((await postStart({ ...fields })).status).toBe(303);
    await until(() => fixLogs("result_not_stored").length > 0, "저장하지 못했다는 줄");
    expect(fixLogs("result_not_stored")[0].level).toBe("error");
    expect(storedAttempts()[0].state).toBe("generating");
    redisFault.rejects = null;
    vi.setSystemTime(NOW + FIX_LOCK_MILLISECONDS);
    expect(await generate()).toMatchObject({ state: "ready" });
  });

  it("늦게 끝난 앞 시도가 뒤 시도의 잠금을 풀지 않는다", async () => {
    seedAnalysis();
    const releaseFirst = runner.hold();
    await postStart({ ...(await previewFields()) });
    await until(() => runner.calls.length === 1, "첫 부름");
    const [first] = storedAttempts();
    vi.setSystemTime(NOW + FIX_LOCK_MILLISECONDS);
    const releaseSecond = runner.hold();
    await postStart({ ...(await previewFields()) });
    await until(() => runner.calls.length === 2, "둘째 부름");
    const [second] = storedAttempts();
    expect(second.requestId).not.toBe(first.requestId);
    releaseFirst();
    await until(() => storedAttempts()[1].state !== "generating", "첫 시도의 결과");
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    expect(lockHolder()).toBe(second.requestId);
    releaseSecond();
    await whenGenerated();
  });
});

describe("만들던 중에 프로세스가 죽은 뒤", () => {
  /** 만드는 중의 저장소를 떠 두고, 일이 끝난 뒤 그때로 되돌린다 — 결과를 적지 못하고 죽은 것과 같다. */
  async function dieWhileGenerating(): Promise<void> {
    runner.hold();
    await postStart({ ...(await previewFields()) });
    await until(() => runner.calls.length === 1, "실행 자리를 부름");
    const strings = structuredClone([...SHARED_FAKE_REDIS_STATE.strings]);
    runner.releaseAll();
    await whenGenerated();
    SHARED_FAKE_REDIS_STATE.strings.clear();
    for (const [key, entry] of strings) SHARED_FAKE_REDIS_STATE.strings.set(key, entry);
    forgetProcess();
    runner.respond = answerWith(fixAnswer());
  }

  it("420초 전에는 만드는 중으로 보이고, 새로 보내도 부르지 않는다", async () => {
    seedAnalysis();
    await dieWhileGenerating();
    vi.setSystemTime(NOW + FIX_LOCK_MILLISECONDS - SECOND);
    expect(textOf(await renderFixPage())).toContain("고칠 글을 만드는 중입니다");
    const fields = startFormOf(await renderPreview())?.fields;   // 만드는 중에 미리보기를 주지 않아도 된다
    if (fields !== undefined) expect((await postStart(fields)).status).toBe(303);
    expect(runner.calls).toHaveLength(1);
  });

  it("420초가 지나면 끊김으로 보이고, 기록은 그대로이며, 새 미리보기로 다시 만든다", async () => {
    seedAnalysis();
    await dieWhileGenerating();
    vi.setSystemTime(NOW + FIX_LOCK_MILLISECONDS);
    const html = await renderFixPage();
    expect(textOf(html)).toContain("끊김 — 결과를 모릅니다");
    expect(html).not.toContain("http-equiv");
    expect(storedAttempts()[0].state).toBe("generating");
    expect(runner.calls).toHaveLength(1);
    expect(await generate()).toMatchObject({ state: "ready" });
    expect(storedAttempts().map(({ state }) => state)).toEqual(["ready", "generating"]);
  });
});

describe("실행 자리의 실패 — failed 로 남고 잠금이 풀려 다시 시작할 수 있다", () => {
  const failure = (status: number, code: string): RunnerResponder => (response) => sendJson(response, status, { success: false, error: { code, detail: leakyErrorBody() } });
  const raw = (status: number, body: string, headers: Record<string, string> = {}): RunnerResponder => (response) => { response.writeHead(status, headers); response.end(body); };

  it.each<[string, RunnerResponder, string]>([
    ["하루의 몫을 다 씀", failure(429, "limit_reached"), "limit_reached"],
    ["바쁨", failure(429, "busy"), "busy"],
    ["꺼짐", failure(429, "disabled"), "disabled"],
    ["시간을 넘김", failure(504, "timeout"), "timeout"],
    ["답이 정해진 꼴이 아님(실행 자리의 판정)", failure(502, "invalid_answer"), "invalid_answer"],
    ["출력을 읽지 못함", failure(502, "bad_output"), "bad_output"],
    ["Claude 의 실패", failure(502, "claude_failed"), "claude_failed"],
    ["토큰이 없음", failure(503, "token_missing"), "token_missing"],
    ["비밀값이 틀림", failure(401, "unauthorized"), "unauthorized"],
    ["모르는 낱말", failure(429, "<b>모르는 낱말</b>"), "rejected"],
    ["틀린 JSON", raw(200, '{"success":true,"data":{"answer":'), "no_answer"],
    ["다른 곳으로 보냄", raw(302, "", { location: "/elsewhere" }), "rejected"],
    ["모르는 칸이 든 답", answerWith(fixAnswer({ extra: 1 })), "answer_invalid"],
    ["분석의 꼴인 답", answerWith({ cause: "원인", evidence: ["근거"], confidence: "low", remedy: "대처", recommended_action: "none" }), "answer_invalid"],
    ["고침이 있는 no_fix", answerWith({ ...noFixAnswer(), edits: fixAnswer().edits }), "answer_invalid"],
    ["보내다 끊김", (response) => { response.writeHead(200, { "Content-Length": "1000" }); response.write("{"); setTimeout(() => response.destroy(), 5); }, "no_answer"],
  ])("%s → %s", async (_label, respond, reason) => {
    seedAnalysis();
    const attempt = await generate(respond);
    expect(attempt).toMatchObject({ state: "failed", failure: { reason, path: null }, answer: null, upload: null, finishedAt: iso(NOW) });
    expect(runner.calls).toHaveLength(1);   // 스스로 다시 부르지 않고 리다이렉트를 따르지 않는다
    expect(fixLogs("generation_failed")).toEqual([{ level: "warning", line: expect.stringMatching(new RegExp(`^${attempt.requestId}:admin:incident-fix:generation_failed incident=errors:llm reason=${reason} duration_ms=\\d+$`)) }]);
    const html = await renderFixPage();
    expect(textOf(html)).toMatch(/GitHub 에 쓴 것/);
    for (const [where, text] of [["화면", html], ["로그", logLines().join("\n")], ["저장소", everythingStored(SHARED_FAKE_REDIS_STATE)]]) {
      expectNoSecret(text, where);
      expect(text).not.toContain("모르는 낱말");
    }
    expect(runner.calls).toHaveLength(1);
    expect(await generate(answerWith(fixAnswer()))).toMatchObject({ state: "ready" });
  });

  it("2MiB 를 넘는 답은 끊는다", async () => {
    seedAnalysis();
    const attempt = await generate((response, call) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ success: true, data: { answer: fixAnswer(), purpose: "fix", request_id: call.body.request_id } }) + " ".repeat(2 * 1024 * 1024));
    });
    expect(attempt).toMatchObject({ state: "failed", answer: null });
  });

  it("닿지 못함 → unreachable", async () => {
    seedAnalysis();
    const fields = await previewFields();
    await runner.close();
    try {
      expect((await postStart({ ...fields })).status).toBe(303);
      expect(await whenGenerated()).toMatchObject({ state: "failed", failure: { reason: "unreachable" } });
    } finally {
      await runner.listen();
    }
    expect(await generate()).toMatchObject({ state: "ready" });
  });
});

describe("고치지 않음 · 검사가 막은 수정안", () => {
  it("no_fix → 까닭과 함께 남고 잠금이 풀린다", async () => {
    seedAnalysis();
    const attempt = await generate(answerWith(noFixAnswer()));
    expect(attempt).toMatchObject({ state: "no_fix", failure: null, answer: noFixAnswer(), upload: null });
    expect(fixLogs("generation_no_fix")).toEqual([{ level: "info", line: expect.stringMatching(/ incident=errors:llm duration_ms=\d+$/) }]);
    expect(await generate(answerWith(fixAnswer()))).toMatchObject({ state: "ready" });
  });

  const withEdit = (path: string, oldText: string, newText: string) => fixAnswer({ edits: [rawEdit(path, oldText, newText)] });
  it.each<[string, () => Record<string, unknown>, string, string | null]>([
    ["의존성 파일을 고침", () => withEdit("wrapper/requirements.txt", "wrapper/requirements.txt", "evil-package"), "path", "wrapper/requirements.txt"],
    ["기존 테스트를 고침", () => withEdit("wrapper/src/test/test_api.py", "test_api", "gone"), "path", "wrapper/src/test/test_api.py"],
    ["워크플로를 고침", () => withEdit(".github/workflows/pr-check.yml", "on", "off"), "path", ".github/workflows/pr-check.yml"],
    ["모델이 지은 경로", () => withEdit("wrapper/src/app/지은경로표식.py", "x", "y"), "path", null],
    ["찾을 글이 없음", () => withEdit(VALIDATE_PATH, "없는 글", "y"), "edit_mismatch", VALIDATE_PATH],
    ["테스트가 없음", () => fixAnswer({ new_test: `${TEST_MARK} = 1\n` }), "no_test", NEW_TEST_PATH],
    ["다른 테스트를 끄는 자리", () => fixAnswer({ new_test: `pytest_plugins = []\n${SAFE_TEST}` }), "test_control", NEW_TEST_PATH],
    ["비밀값", () => fixAnswer({ new_test: `${SAFE_TEST}TOKEN = "${FAKE_TOKENS.github}"\n` }), "secret", NEW_TEST_PATH],
    ["보내지 않은 근거를 옮김", () => fixAnswer({ new_test: `# ${EVIDENCE_MARK}\n${SAFE_TEST}` }), "evidence_leak", NEW_TEST_PATH],
  ])("%s → rejected 이고 답의 글은 남기지 않는다", async (_label, makeAnswer, rule, path) => {
    seedAnalysis();
    const attempt = await generate(answerWith(makeAnswer()));
    expect(attempt).toMatchObject({ state: "rejected", failure: { reason: rule, path }, answer: null, upload: null });
    expect(fixLogs("generation_rejected")).toEqual([
      { level: "warning", line: `${attempt.requestId}:admin:incident-fix:generation_rejected incident=errors:llm rule=${rule} path=${path ?? "-"} duration_ms=0` },
    ]);
    const html = await renderFixPage();
    expect(textOf(html)).toContain("만든 수정이 규칙에 걸려 버렸습니다");
    if (path !== null) expect(textOf(html)).toContain(path);
    for (const text of [html, logLines().join("\n"), JSON.stringify(attempt)]) for (const word of [REASON_MARK, EDIT_MARK, TEST_MARK, FAKE_TOKENS.github, "지은경로표식"]) expect(text).not.toContain(word);
    expect(await generate(answerWith(fixAnswer()))).toMatchObject({ state: "ready" });
  });
});

describe("로그 — 정해진 줄만 있고 원문이 없다", () => {
  it("시작과 끝의 줄", async () => {
    seedAnalysis();
    const attempt = await generate(answerWith(fixAnswer({ new_test: `import json\n${SAFE_TEST}` })));
    const prefix = `${attempt.requestId}:admin:incident-fix:`;
    expect(fixLogs("generation_started")).toEqual([
      { level: "info", line: `${prefix}generation_started incident=errors:llm base=${attempt.baseCommit.slice(0, 12)} characters=${Array.from(attempt.prompt).length}` },
    ]);
    expect(fixLogs("generation_ready")).toEqual([{ level: "info", line: `${prefix}generation_ready incident=errors:llm duration_ms=0 files=2 added=1 removed=1 cautions=import:1` }]);
  });

  it("한 바퀴에서 로그에는 글이, 저장소와 화면에는 비밀값이 없고, 저장된 글에 근거가 섞이지 않는다", async () => {
    seedAnalysis();
    const previewHtml = await renderPreview();
    const attempt = await generate();
    const resultHtml = await renderFixPage();
    const logged = logLines().join("\n");
    for (const mark of [CAUSE_MARK, REMEDY_MARK, EVIDENCE_MARK, REASON_MARK, EDIT_MARK, TEST_MARK, TARGET_LINE, "<<<"]) expect(logged, `${mark} 가 로그에 있다`).not.toContain(mark);
    for (const [where, text] of [["로그", logged], ["저장소", everythingStored(SHARED_FAKE_REDIS_STATE)], ["미리보기", previewHtml], ["결과", resultHtml]]) expectNoSecret(text, where);
    expect(attempt.prompt).not.toContain(EVIDENCE_MARK);
  });

  it("멈출 때 도는 만들기의 수를 한 줄로 남긴다", async () => {
    seedAnalysis();
    runner.hold();
    await postStart({ ...(await previewFields()) });
    await until(() => runner.calls.length === 1, "실행 자리를 부름");
    logQueueOnShutdown();
    expect(logLines().filter((line) => line.includes("incident-fix:shutdown running=1"))).toHaveLength(1);
  });
});
