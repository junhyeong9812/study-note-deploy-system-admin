/** 프롬프트의 세부 — 끝 줄바꿈 표시의 자리 · 표지가 자료에 든 때 · 모르는 테스트 자리. 틀 · 가림 · 상한은 fix-prompt.contract.test.ts 가 본다. */
import { expect, it } from "vitest";
import { buildFixPrompt, type FixPromptInput } from "@/features/incident-fix/lib/fix-prompt";
import { API_PATH, TEST_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const BOUNDARY = "0123456789abcdef0123456789abcdef";
const build = (change: Partial<FixPromptInput>) => buildFixPrompt({
  cause: "원인", remedy: "대처", files: [{ path: API_PATH, content: "a = 1\n" }], testPath: TEST_PATH, boundary: BOUNDARY, ...change,
});

it("끝 줄바꿈이 없다는 표시는 그 파일의 끝 표지 뒤에 붙는다", () => {
  expect(build({ files: [{ path: API_PATH, content: "a = 1" }] })).toMatchObject({
    ok: true, prompt: expect.stringContaining(`${API_PATH}>>>\na = 1\n<<<파일 끝 ${BOUNDARY}>>> (끝 줄바꿈 없음)\n`),
  });
});

it.each([["원인", { cause: `앞 ${BOUNDARY} 뒤` }], ["대처법", { remedy: BOUNDARY }],
  ["파일 경로", { files: [{ path: `wrapper/src/app/${BOUNDARY}.py`, content: "a = 1\n" }] }]])("표지가 %s 에 들어 있으면 만들지 않는다", (_label, change) => {
  expect(build(change)).toEqual({ ok: false, reason: "boundary_in_data" });
});

it("원인과 대처법의 보이지 않는 글자는 U+FFFD 로 드러낸다 — 소스는 그대로", () => {
  const hidden = ["\u200B", "\u00AD", "\u2060", "\uFEFF", "\uFE0F", "\u3164", "\u{E0041}"];
  const text = `앞${hidden.join("가")}뒤`;
  const built = build({ cause: text, remedy: text, files: [{ path: API_PATH, content: "a = '\u200B'\n" }] });
  if (!built.ok) throw new Error(built.reason);
  const shown = `앞${hidden.map(() => "\uFFFD").join("가")}뒤`;
  expect(built.prompt).toContain(`원인:\n${shown}\n대처법:\n${shown}\n`);
  expect(built.prompt).toContain("a = '\u200B'");
});

it("상한도 넘었으면 표지를 먼저 알린다", () => {
  expect(build({ files: [{ path: API_PATH, content: `${BOUNDARY}${"a".repeat(60_000)}\n` }] })).toEqual({ ok: false, reason: "boundary_in_data" });
});

it("프로필에 없는 테스트 자리는 예외다", () => {
  expect(() => build({ testPath: "src/test/x.py" })).toThrow();
});
