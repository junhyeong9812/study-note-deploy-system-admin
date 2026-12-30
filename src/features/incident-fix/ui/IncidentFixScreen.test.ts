/** 수정하기 화면 — 올라갈 것은 접지 않고, 모델이 쓴 글은 글자로만 나온다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BASE_COMMIT, rawFixAnswer } from "@/features/incident-fix/lib/fix-github-test-fakes";
import type { FixCaution, FixCautionKind } from "@/features/incident-fix/lib/fix-patch-check";
import { checkFixPatch } from "@/features/incident-fix/lib/fix-patch-check";
import type { FixStatus, RawFixAnswer, StoredFixAttempt } from "@/features/incident-fix/lib/fix-store";
import {
  FIX_CAUTION_TEXTS, FIX_REFUSAL_TEXTS, FIX_STATUS_TEXTS, INCIDENT_FIX_TEXT, fixFileView, parseIncidentFixQuery,
  type FixAttemptDetail, type IncidentFixScreenData, type IncidentFixScreenOutcome,
} from "@/features/incident-fix/lib/incident-fix-screen";
import { CHAT_PATH, SIMPLE_TEST, TEST_PATH, accepted, edit, patchInput } from "@/features/incident-fix/lib/incident-fix-test-fakes";
import { IncidentFixScreen } from "@/features/incident-fix/ui/IncidentFixScreen";

const AT = "2026-12-30T00:00:00.000Z";

async function render(outcome: IncidentFixScreenOutcome): Promise<string> {
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(createElement(IncidentFixScreen, { outcome }));
}

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}

function attempt(overrides: Partial<StoredFixAttempt> = {}): StoredFixAttempt {
  return {
    version: 1, requestId: "fix-1", incidentId: "errors:llm", incidentSince: null, requestedBy: "admin:jun", startedAt: AT, finishedAt: AT, durationMilliseconds: 41_000,
    service: "llm", baseCommit: BASE_COMMIT, testPath: TEST_PATH, prompt: "보낸 글", state: "ready", failure: null, answer: rawFixAnswer() as unknown as RawFixAnswer, upload: null,
    analysis: { requestId: "adm-1", answer: { cause: "원인", evidence: ["근거"], confidence: "high", remedy: "대처", recommendedAction: "none" } }, ...overrides,
  };
}

function screen(status: FixStatus, fields: Partial<StoredFixAttempt> = {}, detail: FixAttemptDetail = { kind: "none" }, overrides: Partial<IncidentFixScreenData> = {}): IncidentFixScreenOutcome {
  return { kind: "screen", data: {
    checkedAt: AT, incidentId: "errors:llm", incident: { state: "open", kindLabel: "오류 로그", target: "llm" }, refusal: null, preview: null, uploadMissing: ["FIX_GITHUB_APP_ID"],
    openedAsPreview: false,
    history: { ok: true, attempts: [{ kind: "attempt", attempt: attempt(fields), status, answer: { decision: "no_fix", reason: "<b>까닭</b>\u202E끝" }, detail }] }, ...overrides,
  } };
}

function proposal(base: string, content: string, cautions: FixCaution[] = []): FixAttemptDetail {
  return { kind: "proposal", view: {
    repository: "owner/name", baseCommit: BASE_COMMIT, publication: { title: "공개 제목", body: "공개 본문\n둘째 줄", branch: "fix/incident-x" }, cautions, addedLines: 1, removedLines: 1, workflowChanged: false,
    appFiles: [fixFileView({ path: CHAT_PATH, kind: "modified", content }, base, cautions)], newTest: fixFileView({ path: TEST_PATH, kind: "added", content: SIMPLE_TEST }, null, cautions),
  } };
}

const lines = (from: number, count: number) => Array.from({ length: count }, (_unused, index) => `line_${from + index}\n`).join("");

describe("diff 를 접는 법", () => {
  const view = (base: string, content: string, cautions: FixCaution[] = []) => fixFileView({ path: CHAT_PATH, kind: "modified", content }, base, cautions);

  it("여섯까지는 보이고 일곱부터 접는다 · 바뀐 줄은 접지 않는다", () => {
    expect(view(`${lines(0, 6)}old\n${lines(10, 7)}`, `${lines(0, 6)}new\n${lines(10, 7)}`).blocks.map(({ folded, lines: { length } }) => [folded, length])).toEqual([[false, 6], [false, 2], [true, 7]]);
    expect(view(lines(0, 9), lines(20, 9)).blocks.map(({ folded, lines: { length } }) => [folded, length])).toEqual([[false, 18]]);
    expect(fixFileView({ path: TEST_PATH, kind: "added", content: lines(0, 9) }, null, []).blocks.map(({ folded }) => folded)).toEqual([false]);
  });

  it("맞바꾼 두 묶음 — 검사가 짚은 줄을 품은 묶음은 접지 않는다", () => {
    const danger = `${lines(0, 5)}os.environ["X"]\n${lines(5, 4)}`;
    const plain = lines(20, 10);
    const base = `${lines(100, 9)}${danger}${plain}${lines(200, 9)}`;
    const kinds = [];
    for (const [before, after] of [[danger, plain], [plain, danger]]) {
      const input = patchInput({ base: { [CHAT_PATH]: base.replace(danger + plain, before + after) }, edits: [edit(CHAT_PATH, before + after, after + before)] });
      const patch = accepted(checkFixPatch(input));
      const caution = patch.cautions.find(({ kind }) => kind === "environment")!;
      const { blocks } = fixFileView(patch.files.find(({ path }) => path === CHAT_PATH)!, input.baseFiles.get(CHAT_PATH)!, patch.cautions);
      const shown = blocks.filter(({ folded }) => !folded).flatMap((block) => block.lines).find(({ newLine }) => newLine === caution.line);
      expect(shown?.text).toBe('os.environ["X"]');
      kinds.push(shown?.kind);
      expect(blocks[0].folded).toBe(true);   // 맞바꾸지 않은 앞의 9줄은 접힌다
    }
    expect(kinds.sort()).toEqual(["added", "same"]);   // 한쪽에서는 화면의 비교가 그 줄을 "바뀌지 않음"으로 본다
  });

  it("다른 파일의 주의는 접는 데 쓰지 않는다", () => {
    expect(view(`${lines(0, 9)}old\n`, `${lines(0, 9)}new\n`, [{ kind: "import", path: TEST_PATH, line: 2 }]).blocks[0].folded).toBe(true);
  });

  it("끝 줄바꿈 · 이어진 빈칸(탭은 여덟 칸)", async () => {
    expect([view("a\n", "b").endNewline, view("a", "b\n").endNewline, view("a", "b").endNewline]).toEqual(["removed", "added", null]);
    const wide = `x = 1${"\t".repeat(5)}  y()`;
    const html = await render(screen("ready", {}, proposal("a\n", wide, [{ kind: "wide_blank", path: CHAT_PATH, line: 1 }])));
    expect(textOf(html)).toContain("이어진 빈칸 42개 — 뒤에 코드가 있는지 보세요");
    expect(textOf(html)).toContain("파일 끝의 줄바꿈이 없어집니다");
  });

  it("보이지 않는 빈칸과 거꾸로 쓰는 글자는 그 줄 밑에 알린다", async () => {
    const cautions: FixCaution[] = [{ kind: "special_blank", path: CHAT_PATH, line: 1 }, { kind: "trailing_blank", path: CHAT_PATH, line: 1 }, { kind: "right_to_left", path: CHAT_PATH, line: 2 }];
    const text = textOf(await render(screen("ready", {}, proposal("a\n", "x = 'a\u00A0b\u3000c'  \nreturn \u05D0 - 10\n", cautions))));
    expect(text).toContain("보통이 아닌 빈칸 U+00A0 · U+3000");
    expect(text).toContain("줄 끝에 빈칸 2개");
    expect(text).toContain("return \u05D0 - 10오른쪽에서 왼쪽으로 쓰는 글자");
  });

  it("코드와 보낸 글은 글자가 적힌 차례대로 보인다", () => {
    const styles = readFileSync(fileURLToPath(new URL("./IncidentFixScreen.module.css", import.meta.url)), "utf8");
    for (const name of ["lineText", "sentText"]) {
      const rule = new RegExp(`\\.${name} \\{([^}]*)\\}`).exec(styles)![1];
      expect(rule).toMatch(/direction: ltr;/);
      expect(rule).toMatch(/unicode-bidi: bidi-override;/);
    }
  });

  it("비게 되는 파일 — 빈 줄을 더한다고 하지 않는다", async () => {
    const { blocks, endNewline } = view("a\nb\n", "");
    expect(blocks.flatMap((block) => block.lines).map(({ kind, text }) => [kind, text])).toEqual([["removed", "a"], ["removed", "b"]]);
    expect(endNewline).toBeNull();
    const text = textOf(await render(screen("ready", {}, proposal("a\nb\n", ""))));
    expect(text).toContain("이 파일은 비게 됩니다");
    expect(text).not.toContain("파일 끝의 줄바꿈");
    expect(textOf(await render(screen("ready", {}, proposal("a\nb\n", "b\n"))))).not.toContain("비게 됩니다");
  });
});

describe("ready", () => {
  it("정한 차례로 모두 보이고, 단추 없이 꺼져 있다고 말한다", async () => {
    const html = await render(screen("ready", {}, proposal(`${lines(0, 8)}old\n`, `${lines(0, 8)}new\n`, [{ kind: "network", path: CHAT_PATH, line: 9 }])));
    const text = textOf(html);
    const order = [INCIDENT_FIX_TEXT.publicWarning, "owner/name", BASE_COMMIT, "fix/incident-x", "공개 제목", "공개 본문\n둘째 줄", FIX_CAUTION_TEXTS.network, `${CHAT_PATH}:9`, "바뀌지 않은 줄 8개", "old", "new",
      TEST_PATH, "def test_incident():", INCIDENT_FIX_TEXT.reasonPrivate, "<b>까닭</b>끝", INCIDENT_FIX_TEXT.uploadOff, "FIX_GITHUB_APP_ID"];
    let position = -1;
    for (const word of order) {
      const found = text.indexOf(word, position + 1);
      expect(found, word).toBeGreaterThan(position);
      position = found;
    }
    expect(html).not.toMatch(/<(?:form|button|script)\b/);
    const folded = [...html.matchAll(/<details[^>]*>([\s\S]*?)<\/details>/g)].map((match) => textOf(match[1])).join("\n");
    for (const word of ["old", "new", "def test_incident", "공개 본문"]) expect(folded).not.toContain(word);
  });

  it("주의가 없어도 안전하다고 하지 않는다", async () => {
    expect(textOf(await render(screen("ready", {}, proposal("a\n", "b\n"))))).toContain(INCIDENT_FIX_TEXT.noCaution);
  });

  it("주의의 종류마다 글이 나온다", async () => {
    const kinds = Object.keys(FIX_CAUTION_TEXTS) as FixCautionKind[];
    const text = textOf(await render(screen("ready", {}, proposal("a\n", "b\n", kinds.map((kind) => ({ kind, path: CHAT_PATH, line: 1 }))))));
    for (const kind of kinds) expect(text).toContain(FIX_CAUTION_TEXTS[kind]);
  });
});

describe("상태의 글", () => {
  const upload = { startedAt: AT, requestedBy: "admin:jun", commit: BASE_COMMIT, pullRequest: { number: 7, url: "https://github.com/x/y/pull/7" } };
  it.each(["generating", "interrupted", "no_fix", "uploading", "upload_interrupted", "head_mismatch"] as const)("%s", async (status) => {
    const html = await render(screen(status, { upload: status === "head_mismatch" ? upload : null }));
    expect(textOf(html)).toContain(FIX_STATUS_TEXTS[status]);
    expect(html.includes("http-equiv=\"refresh\"")).toBe(status === "generating" || status === "uploading");
  });

  it("실패마다의 글", async () => {
    expect(textOf(await render(screen("rejected", { state: "rejected", failure: { reason: "path", path: "wrapper/requirements.txt" } })))).toContain("만든 수정이 규칙에 걸려 버렸습니다 — 고칠 수 없는 파일 wrapper/requirements.txt");
    for (const [reason, word] of [["timeout", "300초"], ["check_failed", "검사하지 못해"], ["made_up", "made_up"]]) {
      const text = textOf(await render(screen("failed", { state: "failed", failure: { reason, path: null } })));
      expect(text).toContain(word);
      expect(text).toContain("GitHub 에 쓴 것은 없습니다");
    }
    expect(textOf(await render(screen("upload_failed", { state: "upload_failed", failure: { reason: "ruleset_mismatch", path: null } })))).toContain("저장소의 보호 규칙이 기대와 달라 멈췄습니다. GitHub 에 쓴 것은 없습니다");
    const open = await render(screen("head_mismatch", { state: "head_mismatch", upload, failure: { reason: "head_mismatch_open", path: null } }));
    expect(textOf(open)).toContain("지금 GitHub 에서 닫으세요");
    expect(open).toContain('href="https://github.com/x/y/pull/7"');
  });

  it("no_fix 는 까닭을 함께 보이고 실패의 색을 쓰지 않는다", async () => {
    const html = await render(screen("no_fix"));
    expect(textOf(html)).toContain("<b>까닭</b>끝");
    expect(html).not.toContain("failure");
  });

  it("opened", async () => {
    const view = { number: 7, url: upload.pullRequest.url, state: "open", draft: true, headCommit: BASE_COMMIT, mergeable: null } as const;
    const text = textOf(await render(screen("opened", { state: "opened", upload }, { kind: "pull_request", view, check: "passed" })));
    expect(text).toContain("PR #7 · draft · 검사 통과 · 충돌 아직 모름 · 열림");
    expect(text).toContain(INCIDENT_FIX_TEXT.checkPassed);
    expect(text).not.toContain(INCIDENT_FIX_TEXT.pullRequestMoved);
  });

  it("거절의 까닭과 열린 PR 의 링크", async () => {
    const html = await render(screen("ready", {}, { kind: "none" }, { preview: { kind: "refused", refusal: { reason: "open_pull_request", pullRequest: upload.pullRequest } } }));
    expect(textOf(html)).toContain(`${FIX_REFUSAL_TEXTS.open_pull_request} — PR #7`);
  });
});

describe("입력", () => {
  it.each([[{}], [{ incident: "x" }], [{ incident: ["errors:llm", "errors:llm"] }], [{ incident: "errors:llm", preview: "2" }]])("%j 는 거절", (input) => {
    expect(parseIncidentFixQuery(input).ok).toBe(false);
  });
});
