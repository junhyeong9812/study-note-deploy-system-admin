/** 수정 제안의 화면 — `GET /incidents/fix` 가 무엇을 보이고 무엇을 접지 않는가(구현을 보지 않고 계약에서 썼다).
 * 올라갈 것은 모두, 접지 않고, 글자로만 보인다. 올리기 뒤의 상태는 ready 인 기록을 바꿔 적어 본다. */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/temporary-restriction-status", () => ({ isTemporaryRestrictionActive: () => false }));
vi.mock("next/headers", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextHeadersMock());
vi.mock("next/navigation", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).nextNavigationMock());
vi.mock("ioredis", async () => (await import("@/features/incident-fix/lib/incident-fix-screen-test-fakes")).ioredisMock());

import { githubRepositoryFor } from "@/features/deploy-detail/lib/github-repository";
import { lineDiff } from "@/features/incident-fix/lib/fix-diff";
import { fixFingerprint, fixPublication } from "@/features/incident-fix/lib/fix-publication";
import type { FixedFile } from "@/features/incident-fix/lib/fix-patch-check";
import { API_PATH, VALIDATE_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";
import {
  APP_SETTING_NAMES, EDIT_MARK, FAKE_FIX_APP_KEY, HASH, LINES_AFTER, LINES_BEFORE, LLM_ERRORS, NEW_TEST_PATH, REASON_MARK, REPOSITORY_NAME, SAFE_TEST, TARGET_LINE, TEST_MARK,
  UNREADABLE_TEXT, VALIDATE_CONTENT, answerWith, baseRepository, expectNoSecret, fixAnswer, foldedBlocksOf, generate, github, noFixAnswer, postStart, previewFields, rawEdit, renderFixPage,
  rewriteLatestAttempt, runner, seedAnalysis, setUpBench, storedAttempts, tearDownBench, textOf, unfoldedTextOf, until, type PullRequestFixture,
} from "@/features/incident-fix/lib/incident-fix-screen-test-fakes";
import { MINUTE, NOW, SECOND, iso } from "@/features/incidents/lib/incidents-test-fakes";

beforeAll(() => runner.listen());
afterAll(() => runner.close());
beforeEach(() => { setUpBench(); });
afterEach(() => tearDownBench());

const REFRESH = '<meta http-equiv="refresh" content="5"/>';
const NEW_PREVIEW_LINK = 'href="/incidents/fix?incident=errors%3Allm&amp;preview=1"';
const NO_CAUTIONS = "정해진 낱말에 걸린 것이 없습니다. 안전하다는 뜻은 아닙니다.";

/** 기준 파일 하나를 before 로 두고, 전체를 after 로 바꾸는 답으로 ready 까지. */
async function readyWith(before: string, after: string, changes: Record<string, unknown> = {}): Promise<string> {
  seedAnalysis();
  github.current.push(baseRepository({ [API_PATH]: { content: before } }));
  expect(await generate(answerWith(fixAnswer({ edits: [rawEdit(API_PATH, before, after)], ...changes })))).toMatchObject({ state: "ready" });
  return renderFixPage();
}

async function readyPage(changes: Record<string, unknown> = {}): Promise<string> {
  seedAnalysis();
  expect(await generate(answerWith(fixAnswer(changes)))).toMatchObject({ state: "ready" });
  return renderFixPage();
}

describe("ready — 올라갈 것을 모두 보인다", () => {
  it("공개의 뜻 → 저장소 · 커밋 · 브랜치 · 제목 · 본문 → 주의 → diff → 새 테스트 → 까닭 → 꺼짐의 차례로 보인다", async () => {
    const html = await readyPage();
    const baseCommit = github.current.main;
    const files: FixedFile[] = [
      { path: VALIDATE_PATH, kind: "modified", content: VALIDATE_CONTENT.replace(TARGET_LINE, `${EDIT_MARK} = 30`) }, { path: NEW_TEST_PATH, kind: "added", content: SAFE_TEST },
    ];
    const publicationInput = { hash: HASH, baseCommit, files };
    const { title, body, branch } = fixPublication({ ...publicationInput, fingerprint: fixFingerprint({ ...publicationInput, repository: githubRepositoryFor("llm")! }) });
    const text = unfoldedTextOf(html);
    for (const part of [REPOSITORY_NAME, baseCommit, branch, title, ...body.split("\n")]) expect(text).toContain(part);
    const order = [
      "올리면 누구나 볼 수 있고, 닫거나 지워도 공개된 내용은 되돌리지 못합니다.", branch, NO_CAUTIONS, `${EDIT_MARK} = 30`, `${TEST_MARK} = 1`, REASON_MARK, "PR 만들기는 아직 꺼져 있습니다",
    ].map((part) => text.indexOf(part));
    expect(order.every((position) => position >= 0), String(order)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(text).toContain("이 글은 공개되지 않습니다");
    expect(html).not.toContain("http-equiv");
    expectNoSecret(html, "화면");
  });

  it("앱 파일의 지운 줄과 더한 줄 · 새 테스트의 모든 줄은 접힌 곳 밖에 있고, 테스트에는 줄 번호가 있다", async () => {
    const testLines = ["def test_incident():", ...Array.from({ length: 30 }, (_unused, index) => `    step_${index}_end = ${index}`), "    assert step_0_end == 0"];
    const text = unfoldedTextOf(await readyPage({ new_test: `${testLines.join("\n")}\n` }));
    expect(text).toContain(VALIDATE_PATH);
    expect(text).toContain(NEW_TEST_PATH);
    expect(text).toContain(TARGET_LINE);
    expect(text).toContain(`${EDIT_MARK} = 30`);
    let position = text.indexOf(testLines[0]);
    testLines.slice(1).forEach((line, index) => {
      const next = text.indexOf(line, position);
      expect(next, line).toBeGreaterThan(position);
      expect(text.slice(position + testLines[index].length, next + line.length), "줄 번호").toContain(String(index + 2));
      position = next;
    });
  });

  it("바뀌지 않은 줄은 일곱이 이어지면 접고 여섯이면 접지 않는다", async () => {
    const html = await readyPage();   // 앞 일곱 줄 · 바뀐 줄 · 뒤 여섯 줄
    const folded = foldedBlocksOf(html).filter((block) => block.includes("바뀌지 않은 줄"));
    expect(folded).toHaveLength(1);
    expect(folded[0]).toContain("바뀌지 않은 줄 7개");
    for (const line of LINES_BEFORE) expect(folded[0]).toContain(line);
    for (const line of LINES_AFTER) expect(unfoldedTextOf(html)).toContain(line);
  });

  it("주의가 걸린 줄을 품은 묶음은 접지 않는다 — 열 줄 묶음 둘을 맞바꾸면 위험한 줄이 바뀌지 않은 줄로 보인다", async () => {
    const block = (name: string) => Array.from({ length: 10 }, (_unused, index) => (index === 5 ? `${name}_key = os.environ["${name}"]` : `${name}_${index} = ${index}`)).join("\n");
    const before = `${block("first")}\n${block("second")}\n`;
    const after = `${block("second")}\n${block("first")}\n`;
    const same = lineDiff(before, after).filter(({ kind }) => kind === "same");
    expect(same).toHaveLength(10);   // 준비가 맞는가: 한 묶음은 통째로 "바뀌지 않음"이고 그 안에 위험한 줄이 있다
    expect(same.some(({ text }) => text.includes("os.environ"))).toBe(true);
    const html = await readyWith(before, after);
    const text = unfoldedTextOf(html);
    for (const line of [`${API_PATH}:6`, `${API_PATH}:16`, 'first_key = os.environ["first"]', 'second_key = os.environ["second"]']) expect(text).toContain(line);
    expect(foldedBlocksOf(html).filter((folded) => folded.includes("os.environ") && folded.includes("바뀌지 않은 줄"))).toEqual([]);
  });

  it("주의가 다른 묶음에 있으면 걸리지 않은 묶음은 그대로 접는다", async () => {
    const plain = Array.from({ length: 9 }, (_unused, index) => `PLAIN_${index} = ${index}`).join("\n");
    const html = await readyWith(`${plain}\nold = 1\n`, `${plain}\nnew = os.environ["NAME"]\n`);
    expect(foldedBlocksOf(html).some((folded) => folded.includes("바뀌지 않은 줄 9개"))).toBe(true);
    expect(unfoldedTextOf(html)).toContain(`${API_PATH}:10`);
  });

  it.each<[string, string, string]>([
    ["새 import", "import json", "새 import"],
    ["환경 변수", 'value = os.environ["NAME"]', "환경 변수를 읽음"],
    ["다른 프로그램", "subprocess.run(command)", "다른 프로그램이나 글을 실행함"],
    ["바깥 연결", "client = httpx.Client()", "바깥으로 연결함"],
    ["파일", "handle = open(name)", "파일을 읽거나 씀"],
    ["테스트를 알아봄", 'running = "pytest" in names', "앱 코드가 테스트 중인지 알아볼 수 있습니다"],
    ["테스트를 끔", "raise SystemExit", "다른 테스트를 끌 수 있는 코드입니다. PR 의 기존 테스트 수를 꼭 견주세요"],
    ["긴 빈칸(탭은 여덟 칸)", `value = 1${"\t".repeat(5)}   # 뒤`, "이어진 빈칸 43개 — 뒤에 코드가 있는지 보세요"],
  ])("주의 — %s: 뜻과 자리", async (_label, line, meaning) => {
    const text = unfoldedTextOf(await readyWith("first = 1\nsecond = 2\n", `first = 1\n${line}\n`));
    expect(text).toContain(meaning);
    expect(text).toContain(`${API_PATH}:2`);
    expect(text).not.toContain(NO_CAUTIONS);
  });

  it("새 테스트에 걸린 주의도 자리를 보인다", async () => {
    const text = unfoldedTextOf(await readyPage({ new_test: `import json\n${SAFE_TEST}` }));
    expect(text).toContain("새 import");
    expect(text).toContain(`${NEW_TEST_PATH}:1`);
  });

  it.each([["없어집니다", "value = 1\n", "value = 2"], ["생깁니다", "value = 1", "value = 2\n"]])("파일 끝의 줄바꿈이 %s", async (word, before, after) => {
    expect(unfoldedTextOf(await readyWith(before, after))).toContain(`파일 끝의 줄바꿈이 ${word}`);
  });

  it("모델의 글에 든 HTML 은 글자로만 보인다", async () => {
    const hostile = "<script>alert(1)</script><img src=x onerror=alert(2)><a href=\"javascript:alert(3)\">눌러</a></details>";
    const html = await readyPage({
      reason: `까닭 ${hostile}`, edits: [rawEdit(VALIDATE_PATH, TARGET_LINE, `NAME = '${hostile}'`)], new_test: `def test_incident():\n    assert '${hostile}'\n`,
    });
    expect(html).not.toMatch(/<script|<img|href="javascript:/i);
    expect(html.match(/<details\b/g)?.length ?? 0).toBe(html.match(/<\/details>/g)?.length ?? 0);
    for (const line of [`까닭 ${hostile}`, `NAME = '${hostile}'`, `    assert '${hostile}'`]) expect(textOf(html)).toContain(line);
  });

  it("300자인 줄도 자르지 않는다", async () => {
    const longLine = `VALUE = "${"가".repeat(289)}Z"`;
    expect(Array.from(longLine)).toHaveLength(300);
    expect(unfoldedTextOf(await readyWith("value = 1\n", `${longLine}\n`))).toContain(longLine);
  });

  it("PR 만들기가 꺼졌으면 단추 대신 빠진 설정의 이름만 보인다", async () => {
    vi.stubEnv("FIX_GITHUB_PRIVATE_KEY_BASE64", FAKE_FIX_APP_KEY);
    const html = await readyPage();
    expect(textOf(html)).toContain("PR 만들기는 아직 꺼져 있습니다");
    for (const name of APP_SETTING_NAMES.slice(0, 2)) expect(textOf(html)).toContain(name);
    expect(html).not.toContain("이대로 PR 을 만든다");
    expect(html).not.toContain("/api/incidents/fix/pull-request");
    expectNoSecret(html, "화면");
  });

  it("기준을 다시 읽지 못하면 주의가 없다고 말하지 않는다", async () => {
    await readyPage();
    rewriteLatestAttempt({ baseCommit: "c".repeat(40) });   // GitHub 이 모르는 커밋
    const html = await renderFixPage();
    expect(textOf(html)).not.toContain(NO_CAUTIONS);
    expect(html).not.toContain("이대로 PR 을 만든다");
  });

  it("저장된 답이 규칙에 걸리게 바뀌었으면 올라갈 것으로 보이지 않는다", async () => {
    await readyPage();
    rewriteLatestAttempt({ answer: fixAnswer({ edits: [rawEdit("wrapper/requirements.txt", "wrapper/requirements.txt", "evil-package")] }) });
    const html = await renderFixPage();
    expect(textOf(html)).not.toContain(NO_CAUTIONS);
    expect(html).not.toContain("이대로 PR 을 만든다");
  });
});

describe("상태의 글", () => {
  it("아직 없음 → 새 미리보기로 가는 링크만 있고 바깥을 고치지 않는다", async () => {
    seedAnalysis();
    const html = await renderFixPage();
    expect(html).toContain(NEW_PREVIEW_LINK);
    expect(html).not.toContain("http-equiv");
    expect(html).not.toMatch(/<form[^>]*\/api\/incidents\/fix/);
    expect(runner.calls).toEqual([]);
  });

  it("generating → 5초마다 다시 읽고 새로 시작하는 폼이 없다", async () => {
    seedAnalysis();
    runner.hold();
    await postStart({ ...(await previewFields()) });
    await until(() => runner.calls.length === 1, "실행 자리를 부름");
    const html = await renderFixPage();
    expect(html).toContain(REFRESH);
    expect(textOf(html)).toContain("고칠 글을 만드는 중입니다(길면 5분 남짓). 그동안 채팅과 분석은 \"바쁨\"을 받습니다");
    expect(html).not.toMatch(/<form[^>]*\/api\/incidents\/fix/);
    expect(runner.calls).toHaveLength(1);
  });

  it("no_fix → 까닭을 글자로 보이고 실패의 색을 쓰지 않는다", async () => {
    seedAnalysis();
    await generate(answerWith(noFixAnswer(`설정의 문제다 <b>${REASON_MARK}</b>`)));
    const html = await renderFixPage();
    expect(textOf(html)).toContain("Claude 가 고치지 않았습니다");
    expect(textOf(html)).toContain(`설정의 문제다 <b>${REASON_MARK}</b>`);
    expect(/<[^>]*>[^<]*Claude 가 고치지 않았습니다/.exec(html)![0]).not.toMatch(/failure|problem|role="alert"/);
    expect(html).toContain(NEW_PREVIEW_LINK);
    expect(html).not.toContain("http-equiv");
  });

  it("실행 자리가 시간을 넘김 → 분석의 240초가 아니라 이 용도의 글이다", async () => {
    seedAnalysis();
    await generate((response) => { response.writeHead(504, { "Content-Type": "application/json" }); response.end('{"success":false,"error":{"code":"timeout"}}'); });
    const html = await renderFixPage();
    expect(textOf(html)).not.toContain("240초");
    expect(html).toContain(NEW_PREVIEW_LINK);
    expect(html).not.toContain("http-equiv");
  });

  it("rejected → 규칙의 뜻과 경로 · 새 미리보기로만 다시 시작한다", async () => {
    seedAnalysis();
    await generate(answerWith(fixAnswer({ edits: [rawEdit("wrapper/requirements.txt", "a", "b")] })));
    const html = await renderFixPage();
    expect(textOf(html)).toMatch(/만든 수정이 규칙에 걸려 버렸습니다 — .+wrapper\/requirements\.txt/);
    expect(html).toContain(NEW_PREVIEW_LINK);
    expect(runner.calls).toHaveLength(1);
  });

  const broken: [string, () => Record<string, unknown> | string][] = [
    ["JSON 이 아님", () => "{"],
    ["다른 판", () => ({ version: 2 })],
    ["모르는 상태", () => ({ state: "done" })],
    ["답이 없는 ready", () => ({ answer: null })],
    ["까닭이 없는 failed", () => ({ state: "failed", answer: null })],
    ["답이 있는 rejected", () => ({ state: "rejected", failure: { reason: "path", path: null } })],
    ["모르는 칸이 든 답", () => ({ answer: fixAnswer({ extra: 1 }) })],
    ["고침이 없는 fix", () => ({ answer: fixAnswer({ edits: [] }) })],
    ["글이 아닌 까닭", () => ({ answer: fixAnswer({ reason: { html: "<b>" } }) })],
  ];
  it.each(broken)("읽을 수 없는 기록 — %s", async (_label, change) => {
    await readyPage();
    rewriteLatestAttempt(change());
    const html = await renderFixPage();
    expect(textOf(html)).toMatch(UNREADABLE_TEXT);
    for (const word of [REASON_MARK, EDIT_MARK, TEST_MARK]) expect(html).not.toContain(word);
  });
});

describe("올리기 뒤의 상태를 읽어 보인다", () => {
  const COMMIT = "5".repeat(40);
  const upload = (changes: Record<string, unknown> = {}) => ({ startedAt: iso(NOW), requestedBy: "admin:fake", commit: null, pullRequest: null, ...changes });
  const link = { number: 7, url: `https://github.com/${REPOSITORY_NAME}/pull/7` };

  it("uploading → 다시 읽고, 180초가 지나면 결과를 모른다고 말한다", async () => {
    await readyPage();
    rewriteLatestAttempt({ state: "uploading", upload: upload() });
    vi.setSystemTime(NOW + 3 * MINUTE - SECOND);
    const running = await renderFixPage();
    expect(running).toContain(REFRESH);
    expect(textOf(running)).toContain("PR 을 만드는 중입니다");
    vi.setSystemTime(NOW + 3 * MINUTE);
    const interrupted = await renderFixPage();
    expect(interrupted).not.toContain("http-equiv");
    expect(textOf(interrupted)).toContain("결과를 모릅니다. 다시 누르면 GitHub 에서 먼저 찾아봅니다");
    expect(storedAttempts()[0].state).toBe("uploading");
  });

  it("head_mismatch → 닫았다고 말하고 다시 누를 수 없다", async () => {
    await readyPage();
    rewriteLatestAttempt({ state: "head_mismatch", failure: { reason: "head_mismatch", path: null }, upload: upload({ commit: COMMIT, pullRequest: link }) });
    const html = await renderFixPage();
    expect(textOf(html)).toContain("PR 의 내용이 올린 것과 달라 닫았습니다");
    expect(html).not.toContain("이대로 PR 을 만든다");
  });

  const run = (status: string, conclusion: string | null, application = 15_368) => [{ name: "test", head_sha: COMMIT, status, conclusion, app: { id: application } }];
  async function openedText(pull: Partial<PullRequestFixture>, checkRuns: Record<string, unknown>[]): Promise<string> {
    await readyPage();
    rewriteLatestAttempt({ state: "opened", upload: upload({ commit: COMMIT, pullRequest: link }) });
    github.current.pulls = [{ number: 7, headRef: `fix/incident-${HASH}-0a1b2c3d`, headSha: COMMIT, ...pull }];
    github.current.checkRuns = checkRuns;
    const html = await renderFixPage();
    expect(html).toContain(`href="${link.url}"`);
    expect(html).not.toContain("http-equiv");
    const text = textOf(html);
    expect(text).toContain("PR #7");
    return text;
  }

  it.each<[string, Record<string, unknown>[], string]>([
    ["기다림", run("queued", null), "기다림"], ["도는 중", run("in_progress", null), "도는 중"], ["실패", run("completed", "failure"), "실패"],
    ["검사가 없음", [], "모름"], ["다른 앱이 만든 같은 이름의 검사", run("completed", "success", 1), "모름"],
  ])("opened — 검사 %s", async (_label, checkRuns, word) => {
    const text = await openedText({}, checkRuns);
    expect(text).toMatch(new RegExp(`검사[^가-힣]*${word}`));
    expect(text).not.toContain("테스트를 통과했습니다");
  });

  it("opened — 검사가 통과해도 안전하다고 말하지 않는다", async () => {
    expect(await openedText({}, run("completed", "success"))).toContain("테스트를 통과했습니다. 안전하다는 뜻은 아닙니다. 병합 전에 diff 와 기존 테스트 수를 보세요");
  });

  it.each<[string, Partial<PullRequestFixture>, RegExp]>([
    ["충돌 없음 · 열림", { mergeable: true }, /충돌[^가-힣]*없음[\s\S]*열림/], ["충돌 있음", { mergeable: false }, /충돌[^가-힣]*있음/], ["충돌을 아직 모름", { mergeable: null }, /충돌[^가-힣]*아직 모름/],
    ["닫힘", { state: "closed" }, /닫힘/], ["병합됨", { state: "closed", merged: true }, /병합됨/],
  ])("opened — %s", async (_label, pull, expected) => {
    expect(await openedText(pull, run("completed", "success"))).toMatch(expected);
  });
});

describe("화면의 소스", () => {
  const directory = fileURLToPath(new URL("../../features/incident-fix/ui/", import.meta.url));
  const sourcesOf = (extension: string) => readdirSync(directory).filter((name) => name.endsWith(extension) && !name.includes(".test.")).map((name) => readFileSync(`${directory}${name}`, "utf8"));

  it("브라우저 스크립트가 없고 HTML 을 그대로 꽂지 않는다", () => {
    const sources = sourcesOf(".tsx");
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) expect(source).not.toMatch(/["']use client["']|dangerouslySetInnerHTML|server-config|\/server\//);
  });

  it("긴 줄은 접어 보인다 — 가로로 밀거나 자르지 않는다", () => {
    const styles = sourcesOf(".css").join("\n");
    expect(styles).toMatch(/white-space:\s*pre-wrap/);
    expect(styles).toMatch(/overflow-wrap:\s*anywhere/);
    expect(styles).not.toMatch(/text-overflow:\s*ellipsis|white-space:\s*(?:nowrap|pre)\s*;/);
  });
});
