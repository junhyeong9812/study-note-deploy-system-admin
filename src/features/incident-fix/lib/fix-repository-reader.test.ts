/** GitHub 읽기 — 읽기 목록 밖의 내용은 부르지 않고, 받은 바이트가 트리의 해시와 같은 UTF-8 일 때만 받는다. 실패는 고정 낱말뿐. */
import { beforeEach, describe, expect, it } from "vitest";
import {
  BASE_COMMIT, BASE_TREE, ENVIRONMENT_FILE_SHA, REPOSITORY, createFakeGitHub, gitBlobSha, treeEntriesFor, type FakeGitHub,
} from "@/features/incident-fix/lib/fix-github-test-fakes";
import { createFixRepositoryCache, createFixRepositoryReader, type FixRepositoryReaderOptions } from "@/features/incident-fix/lib/fix-repository-reader";
import { CHAT_PATH, LLM_READABLE_PATHS, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const UNAVAILABLE = { ok: false, reason: "source_unavailable" };
let github: FakeGitHub;

function reader(overrides: Partial<FixRepositoryReaderOptions> = {}) {
  return createFixRepositoryReader({
    baseUrl: "https://api.github.com", token: "", repository: REPOSITORY, profile: llmProfile(), fetch: (input, init) => github.respond(new URL(input), init), ...overrides,
  });
}

function blobCalls(): string[] {
  return github.calls.filter((call) => call.includes("/git/blobs/"));
}

beforeEach(() => { github = createFakeGitHub(); });

describe("스냅샷", () => {
  it("읽기 목록의 파일만 내용을 읽는다", async () => {
    const read = await reader().snapshot(BASE_COMMIT);
    expect(read).toMatchObject({ ok: true, value: { commit: BASE_COMMIT, tree: BASE_TREE } });
    if (!read.ok) return;
    expect([...read.value.files.keys()]).toEqual([...LLM_READABLE_PATHS].sort());
    expect(read.value.files.get(CHAT_PATH)).toBe(github.files.get(CHAT_PATH));
    expect(blobCalls().some((call) => call.includes(ENVIRONMENT_FILE_SHA))).toBe(false);
  });

  it("entries 는 내용을 부르지 않는다", async () => {
    expect(await reader().entries(BASE_COMMIT)).toEqual({ ok: true, value: github.entries });
    expect(blobCalls()).toEqual([]);
  });

  it("한꺼번에 다섯까지만 부른다", async () => {
    let active = 0;
    let highest = 0;
    await reader({ fetch: async (input, init) => {
      active += 1;
      highest = Math.max(highest, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return github.respond(new URL(input), init);
    } }).snapshot(BASE_COMMIT);
    expect(highest).toBe(5);
  });

  it("내용은 해시로 · 스냅샷은 커밋으로 기억한다", async () => {
    const cache = createFixRepositoryCache();
    await reader({ cache }).snapshot(BASE_COMMIT);
    const before = github.calls.length;
    await reader({ cache }).snapshot(BASE_COMMIT);
    expect(github.calls).toHaveLength(before);
    const blobsBefore = blobCalls().length;
    await reader({ cache }).snapshot("c".repeat(40));
    expect(blobCalls()).toHaveLength(blobsBefore);
  });

  it("BOM 과 끝 줄바꿈 없는 글을 그대로 읽는다", async () => {
    github.files.set(CHAT_PATH, "\uFEFF값 = 1");
    github.entries = treeEntriesFor(github.files);
    const read = await reader().snapshot(BASE_COMMIT);
    expect(read.ok && read.value.files.get(CHAT_PATH)).toBe("\uFEFF값 = 1");
  });

  it("UTF-8 이 아니면 source_unreadable", async () => {
    github.files.set(CHAT_PATH, Uint8Array.from([0x61, 0xff, 0x62]));
    github.entries = treeEntriesFor(github.files);
    expect(await reader().snapshot(BASE_COMMIT)).toEqual({ ok: false, reason: "source_unreadable" });
  });

  it("트리의 해시와 다른 내용이면 source_unreadable · 기억하지 않는다", async () => {
    const cache = createFixRepositoryCache();
    github.overrides.set(`/git/blobs/${gitBlobSha(github.files.get(CHAT_PATH)!)}`, () => Response.json({ encoding: "base64", content: Buffer.from("다른 글").toString("base64") }));
    expect(await reader({ cache }).snapshot(BASE_COMMIT)).toEqual({ ok: false, reason: "source_unreadable" });
    expect(cache.snapshots.size).toBe(0);
    expect([...cache.blobs.values()]).not.toContain("다른 글");
  });

  it("잘린 트리 · 틀린 커밋 꼴은 실패", async () => {
    github.truncated = true;
    expect(await reader().snapshot(BASE_COMMIT)).toEqual(UNAVAILABLE);
    github.calls.length = 0;
    expect(await reader().snapshot("../../x")).toEqual(UNAVAILABLE);
    expect(github.calls).toEqual([]);
  });
});

describe("호출의 꼴과 실패", () => {
  it("토큰이 있을 때만 Authorization · 호출자 머리글과 추적 ID 는 없다", async () => {
    await reader().mainCommit();
    await reader({ token: "fake-github-token-marker" }).mainCommit();
    expect(github.headers.map((headers) => headers.get("authorization"))).toEqual([null, "Bearer fake-github-token-marker"]);
    for (const headers of github.headers) expect([...headers.keys()].filter((name) => name !== "authorization").sort()).toEqual(["accept", "x-github-api-version"]);
  });

  it("한도는 rate_limited, 그 밖의 실패는 source_unavailable", async () => {
    const answers: [() => Response | Promise<Response>, string][] = [
      [() => new Response("{}", { status: 429 }), "rate_limited"],
      [() => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }), "rate_limited"],
      [() => new Response("{}", { status: 403 }), "source_unavailable"],
      [() => new Response("{}", { status: 404 }), "source_unavailable"],
      [() => new Response(null, { status: 302, headers: { location: "https://evil.example.test" } }), "source_unavailable"],
      [() => new Response("<html>"), "source_unavailable"],
      [() => Response.json({ object: { sha: "main" } }), "source_unavailable"],
      [() => { throw new Error("connect ECONNREFUSED"); }, "source_unavailable"],
    ];
    for (const [answer, reason] of answers) {
      github.overrides.set("/git/ref", answer);
      expect(await reader().mainCommit()).toEqual({ ok: false, reason });
    }
  });

  it("묶음의 기한이 지나면 남은 것을 부르지 않는다", async () => {
    const batch = new AbortController();
    const reading = reader({ timeoutSignal: (milliseconds) => (milliseconds === 15_000 ? batch.signal : new AbortController().signal) });
    expect((await reading.mainCommit()).ok).toBe(true);
    batch.abort();
    const before = github.calls.length;
    expect(await reading.snapshot(BASE_COMMIT)).toEqual(UNAVAILABLE);
    expect(github.calls).toHaveLength(before);
  });
});

describe("열린 PR", () => {
  const PREFIX = "fix/incident-0a1b2c3d4e5f-";
  const row = (number: number, ref: string, fullName: string | null = `${REPOSITORY.owner}/${REPOSITORY.name}`) => ({
    number, html_url: `https://github.com/${REPOSITORY.owner}/${REPOSITORY.name}/pull/${number}`, head: { ref, repo: fullName === null ? null : { full_name: fullName } },
  });

  it("우리 저장소의 그 문제 브랜치만 — 갈라 나간 저장소와 다른 문제는 아니다", async () => {
    github.pullRequests = [row(1, `${PREFIX}aaaaaaaa`, "someone/fork"), row(2, `${PREFIX}aaaaaaaa`, null), row(3, "fix/incident-ffffffffffff-aaaaaaaa")];
    expect(await reader().openPullRequest(PREFIX)).toEqual({ ok: true, value: null });
    github.pullRequests.push(row(4, `${PREFIX}bbbbbbbb`));
    expect(await reader().openPullRequest(PREFIX)).toEqual({ ok: true, value: { number: 4, url: `https://github.com/${REPOSITORY.owner}/${REPOSITORY.name}/pull/4` } });
  });

  it("100개가 꽉 찼는데 없으면 모른다", async () => {
    github.pullRequests = Array.from({ length: 100 }, (_unused, index) => row(index + 1, "feature/x"));
    expect(await reader().openPullRequest(PREFIX)).toEqual(UNAVAILABLE);
  });
});

describe("PR 의 상태와 검사", () => {
  it.each([[{ state: "open", merged: false, mergeable: null }, "open", null], [{ state: "closed", merged: false, mergeable: false }, "closed", false], [{ state: "closed", merged: true, mergeable: true }, "merged", true]])(
    "%j", async (fields, state, mergeable) => {
      github.pullRequest = { number: 7, html_url: "https://github.com/x/y/pull/7", draft: true, head: { sha: BASE_COMMIT }, ...fields };
      expect(await reader().pullRequest(7)).toEqual({ ok: true, value: { number: 7, url: "https://github.com/x/y/pull/7", draft: true, headCommit: BASE_COMMIT, state, mergeable } });
    });

  it("GitHub Actions 의 test 만, 가장 나중 것을 본다", async () => {
    const run = (id: number, status: string, conclusion: string | null, appId = 15_368) => ({ id, name: "test", status, conclusion, app: { id: appId } });
    const cases: [unknown[], string][] = [
      [[], "missing"], [[run(1, "completed", "success", 999)], "missing"], [[run(1, "queued", null)], "waiting"], [[run(1, "in_progress", null)], "running"],
      [[run(1, "completed", "success")], "passed"], [[run(1, "completed", "skipped")], "failed"], [[run(2, "completed", "failure"), run(1, "completed", "success")], "failed"],
    ];
    for (const [checkRuns, expected] of cases) {
      github.checkRuns = checkRuns;
      expect(await reader().testCheck(BASE_COMMIT)).toEqual({ ok: true, value: expected });
    }
  });
});
