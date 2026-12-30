/** 저장과 만들기 — 한 문제에 하나만 돌고, 거절된 답은 어디에도 남지 않고, 꼴이 어긋난 기록은 읽지 않는다. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRedis, createFakeRedisState, everythingStored, type FakeRedisState } from "@/features/incident-analysis/lib/analysis-test-fakes";
import { parseFixAnswer } from "@/features/incident-fix/lib/fix-answer";
import { BASE_COMMIT, NO_FIX_ANSWER, createFakeGitHub, rawFixAnswer } from "@/features/incident-fix/lib/fix-github-test-fakes";
import { createFixGeneration, type FixGenerationRequest } from "@/features/incident-fix/lib/fix-generation";
import type { FixRunResult } from "@/features/incident-fix/lib/fix-runner-client";
import { createFixStore, incidentFixKeys, type RawFixAnswer, type StoredFixAttempt } from "@/features/incident-fix/lib/fix-store";
import { CHAT_PATH, LLM_BASE_PATHS, TEST_PATH, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const INCIDENT = "errors:llm";
const CAUSE_MARK = "원인의 표지 글자들이 길게 이어진 문장입니다";
const EVIDENCE_MARK = "근거에만 있는 표지 글자들이 길게 이어진 줄";
let now: number;
let state: FakeRedisState;
let run: (prompt: string, requestId: string) => Promise<FixRunResult>;
let logs: string[];
let nextId: number;

function answered(raw: Record<string, unknown>): FixRunResult {
  return { kind: "answered", answer: parseFixAnswer(raw)!, raw: raw as unknown as RawFixAnswer };
}

function setUp(breakRedis: (redis: FakeRedis) => void = () => undefined) {
  const redis = new FakeRedis(state);
  breakRedis(redis);
  const store = createFixStore({ redis, clock: () => now });
  const generation = createFixGeneration({
    store, clock: () => now, runFix: (prompt, requestId) => run(prompt, requestId), newRequestId: () => `fix-${nextId++}`,
    log: (requestId, message, level) => { logs.push(`${level} ${requestId} ${message}`); },
  });
  return { store, generation };
}

function request(overrides: Partial<FixGenerationRequest> = {}): FixGenerationRequest {
  return {
    incidentId: INCIDENT, incidentSince: null, requestedBy: "admin:jun", service: "llm", baseCommit: BASE_COMMIT, testPath: TEST_PATH, prompt: "보낼 글", characters: 4,
    analysis: { requestId: "adm-1", answer: { cause: CAUSE_MARK, evidence: [EVIDENCE_MARK], confidence: "high", remedy: "대처", recommendedAction: "none" } },
    source: { profile: llmProfile(), baseFiles: createFakeGitHub().files as Map<string, string>, basePaths: LLM_BASE_PATHS }, ...overrides,
  };
}

async function finish(result: FixRunResult) {
  run = async () => { now += 41_000; return result; };
  const { store, generation } = setUp();
  await generation.start(request());
  await generation.whenIdle();
  const history = await store.history(INCIDENT);
  if (!history.ok || history.entries[0]?.kind !== "attempt") throw new Error("기록이 없다");
  return history.entries[0];
}

beforeEach(() => {
  now = Date.parse("2026-12-30T00:00:00.000Z");
  state = createFakeRedisState(() => now);
  logs = [];
  nextId = 1;
  run = async () => answered(rawFixAnswer());
});

describe("만들기의 끝", () => {
  it("검사를 지난 답 → ready", async () => {
    const entry = await finish(answered(rawFixAnswer()));
    expect(entry).toMatchObject({ status: "ready", answer: { decision: "fix" }, attempt: { durationMilliseconds: 41_000, answer: rawFixAnswer(), failure: null, requestedBy: "admin:jun" } });
    expect(logs).toEqual([
      `info fix-1 incident-fix:generation_started incident=${INCIDENT} base=${"a".repeat(12)} characters=4`,
      `info fix-1 incident-fix:generation_ready incident=${INCIDENT} duration_ms=41000 files=2 added=1 removed=1 cautions=import:1`,
    ]);
    expect(state.strings.has(incidentFixKeys(INCIDENT).lock)).toBe(false);
  });

  it("no_fix", async () => {
    expect(await finish(answered(NO_FIX_ANSWER))).toMatchObject({ status: "no_fix", answer: { decision: "no_fix", reason: NO_FIX_ANSWER.reason } });
    expect(logs[1]).toBe(`info fix-1 incident-fix:generation_no_fix incident=${INCIDENT} duration_ms=41000`);
  });

  it("실행 자리의 실패 → failed", async () => {
    expect(await finish({ kind: "failed", reason: "timeout" })).toMatchObject({ status: "failed", attempt: { failure: { reason: "timeout", path: null } } });
    expect(logs[1]).toBe(`warning fix-1 incident-fix:generation_failed incident=${INCIDENT} reason=timeout duration_ms=41000`);
  });

  it("쓰기 목록 밖을 고치는 답 → path 로 거절", async () => {
    const entry = await finish(answered(rawFixAnswer({ edits: [{ path: "wrapper/requirements.txt", old_text: "#", new_text: "##" }] })));
    expect(entry).toMatchObject({ status: "rejected", attempt: { failure: { reason: "path", path: "wrapper/requirements.txt" } } });
    expect(logs[1]).toBe(`warning fix-1 incident-fix:generation_rejected incident=${INCIDENT} rule=path path=wrapper/requirements.txt duration_ms=41000`);
  });

  it("보내지 않은 근거를 옮긴 답도 거절하고, 거절된 답은 저장과 로그에 남기지 않는다", async () => {
    const entry = await finish(answered(rawFixAnswer({ reason: "까닭의 표지", edits: [{ path: CHAT_PATH, old_text: "    return limit\n", new_text: `    return 1  # ${EVIDENCE_MARK}\n` }] })));
    expect(entry).toMatchObject({ status: "rejected", answer: null, attempt: { answer: null, failure: { reason: "evidence_leak" } } });
    expect(everythingStored(state)).not.toContain("까닭의 표지");
    expect(logs.join("\n")).not.toMatch(/표지|return 1/);
  });

  it("실행 자리의 부르기가 던져도 failed 로 끝난다", async () => {
    run = async () => { throw new Error("비밀"); };
    const { store, generation } = setUp();
    await generation.start(request());
    await generation.whenIdle();
    expect(await store.history(INCIDENT)).toMatchObject({ entries: [{ status: "failed", attempt: { failure: { reason: "no_answer" } } }] });
    expect(logs.join("\n")).not.toContain("비밀");
  });
});

describe("한 문제에 하나", () => {
  it("두 자리에서 함께 눌러도 실행 자리는 한 번", async () => {
    const runs = vi.fn(async () => answered(rawFixAnswer()));
    run = runs;
    const [blue, green] = [setUp(), setUp()];
    const results = await Promise.all([blue.generation.start(request()), green.generation.start(request())]);
    await Promise.all([blue.generation.whenIdle(), green.generation.whenIdle()]);
    expect(results.map(({ kind }) => kind).sort()).toEqual(["already_running", "started"]);
    expect(runs).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 2])("Redis 가 명령 %i개 뒤에 멈추면 부르지 않는다", async (commands) => {
    const runs = vi.fn(async () => answered(rawFixAnswer()));
    run = runs;
    state.downAfterCommands = commands;
    expect(await setUp().generation.start(request())).toEqual({ kind: "store_unavailable" });
    expect(runs).not.toHaveBeenCalled();
  });

  it.each([["lrange"], ["del"], ["ltrim"], ["pexpire"]])("기록과 목록을 적은 뒤 정리(%s)만 못 하면 시작한 것이고 로그에 남긴다", async (command) => {
    const full = setUp();
    for (let count = 0; count < 5; count += 1) { await full.generation.start(request()); await full.generation.whenIdle(); }
    logs = [];
    const { store, generation } = setUp((redis) => {
      const original = redis[command as "ltrim"].bind(redis) as (...parts: unknown[]) => Promise<"OK">;
      Object.assign(redis, { [command]: async (...parts: unknown[]) => {
        if (String(parts[0]).includes(":lock")) return original(...parts);
        throw new Error("connect ECONNREFUSED");
      } });
    });
    expect(await generation.start(request())).toEqual({ kind: "started", requestId: "fix-6" });
    await generation.whenIdle();
    expect(logs[0]).toBe(`warning fix-6 incident-fix:history_not_trimmed incident=${INCIDENT}`);
    if (command !== "lrange") expect(await store.history(INCIDENT)).toMatchObject({ entries: [{ status: "ready", attempt: { requestId: "fix-6" } }, {}, {}, {}, {}] });
  });

  it("목록에 적지 못한 기록은 남기지 않는다", async () => {
    const { generation } = setUp((redis) => { redis.lpush = async () => { throw new Error("connect ECONNREFUSED"); }; });
    expect(await generation.start(request())).toEqual({ kind: "store_unavailable" });
    expect([...state.strings.keys(), ...state.lists.keys()]).toEqual([]);
  });

  it("결과를 적지 못하면 error 로 알리고, 420초 뒤 끊김으로 보인다", async () => {
    run = async () => { state.down = true; return answered(rawFixAnswer()); };
    const { store, generation } = setUp();
    await generation.start(request());
    await generation.whenIdle();
    expect(logs[1]).toBe(`error fix-1 incident-fix:result_not_stored incident=${INCIDENT}`);
    state.down = false;
    now += 419_999;
    expect(await store.history(INCIDENT)).toMatchObject({ entries: [{ status: "generating" }] });
    expect(await store.acquireLock(INCIDENT, "fix-x", 1)).toBe("held");
    now += 1;
    expect(await store.history(INCIDENT)).toMatchObject({ entries: [{ status: "interrupted" }] });
    expect(await store.acquireLock(INCIDENT, "fix-x", 1)).toBe("acquired");
  });
});

describe("저장", () => {
  it("최근 5건만 남기고 밀려난 기록은 지운다", async () => {
    const { store, generation } = setUp();
    for (let count = 0; count < 6; count += 1) {
      await generation.start(request());
      await generation.whenIdle();
    }
    const history = await store.history(INCIDENT);
    expect(history.ok && history.entries.map((entry) => entry.kind === "attempt" && entry.attempt.requestId)).toEqual(["fix-6", "fix-5", "fix-4", "fix-3", "fix-2"]);
    expect(state.strings.has(incidentFixKeys(INCIDENT).attempt("fix-1"))).toBe(false);
  });

  it("남의 잠금은 풀지 않는다 · 서명 값은 한 번만", async () => {
    const { store } = setUp();
    await store.acquireLock(INCIDENT, "fix-a", 1_000);
    await store.releaseLock(INCIDENT, "fix-b");
    expect(await store.acquireLock(INCIDENT, "fix-b", 1_000)).toBe("held");
    expect([await store.claimToken("t"), await store.claimToken("t")]).toEqual(["claimed", "used"]);
    expect([...state.strings.keys()].join()).not.toContain(":t");
  });

  it("상태와 칸이 어긋나거나 꼴이 틀린 기록은 unreadable", async () => {
    const { attempt } = await finish(answered(rawFixAnswer()));
    const { store } = setUp();
    const upload = { startedAt: attempt.startedAt, requestedBy: "admin:jun", commit: null, pullRequest: null };
    const pullRequest = { number: 3, url: "https://github.com/x/y/pull/3" };
    const readBack = async (fields: Partial<Record<keyof StoredFixAttempt, unknown>>) => {
      state.strings.get(incidentFixKeys(INCIDENT).attempt(attempt.requestId))!.value = JSON.stringify({ ...attempt, ...fields });
      const history = await store.history(INCIDENT);
      return history.ok && history.entries[0].kind === "attempt" ? history.entries[0].status : "unreadable";
    };
    const failure = { reason: "github_unavailable", path: null };
    expect(await readBack({})).toBe("ready");
    expect(await readBack({ state: "uploading", upload: { ...upload, startedAt: new Date(now - 179_999).toISOString() } })).toBe("uploading");
    expect(await readBack({ state: "uploading", upload: { ...upload, startedAt: new Date(now - 180_000).toISOString() } })).toBe("upload_interrupted");
    expect(await readBack({ state: "upload_failed", upload, failure })).toBe("upload_failed");
    const uploaded = { ...upload, commit: BASE_COMMIT, pullRequest };
    expect(await readBack({ state: "opened", upload: uploaded })).toBe("opened");
    expect(await readBack({ state: "head_mismatch", upload: uploaded, failure })).toBe("head_mismatch");
    for (const fields of [
      { answer: null }, { answer: NO_FIX_ANSWER }, { answer: rawFixAnswer({ extra: 1 }) }, { failure }, { upload }, { version: 2 }, { incidentId: "errors:backend" }, { baseCommit: "main" },
      { service: "nothing" }, { analysis: { requestId: "x", answer: {} } }, { state: "opened", upload }, { state: "opened", upload: { ...uploaded, commit: null } }, { state: "opened", upload: { ...uploaded, pullRequest: null } },
      { state: "head_mismatch", failure, upload: { ...uploaded, commit: null } }, { state: "head_mismatch", failure, upload: { ...uploaded, pullRequest: null } }, { state: "failed", failure }, { state: "generating" }, { state: "unknown" },
      { state: "opened", upload: { ...uploaded, pullRequest: { number: 3, url: "javascript:alert(1)" } } }, { state: "rejected", answer: null, failure: { reason: "made_up", path: null } },
    ]) expect(await readBack(fields), JSON.stringify(fields)).toBe("unreadable");
  });
});
