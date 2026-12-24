/** 답의 꼴 — 하나라도 틀리면 null(고쳐 쓰지도 잘라 내지도 않는다). 길이는 코드 포인트. */
import { describe, expect, it } from "vitest";
import { parseFixAnswer } from "@/features/incident-fix/lib/fix-answer";

const edit = (over: object = {}) => ({ path: "a.py", old_text: "a", new_text: "", ...over });
const fix = (over: object = {}) => ({ decision: "fix", reason: "까닭", edits: [edit()], new_test: "def test_a(): pass", ...over });
const noFix = (over: object = {}) => ({ decision: "no_fix", reason: "까닭", edits: [], new_test: "", ...over });

describe("맞는 답", () => {
  it("fix · no_fix", () => {
    expect(parseFixAnswer(fix())).toEqual({ decision: "fix", reason: "까닭", edits: [{ path: "a.py", oldText: "a", newText: "" }], newTest: "def test_a(): pass" });
    expect(parseFixAnswer(noFix())).toEqual({ decision: "no_fix", reason: "까닭" });
  });

  it("길이의 경계 안쪽 — 이모지도 한 자", () => {
    expect(parseFixAnswer(fix({
      reason: "😀".repeat(2_000), new_test: "😀".repeat(12_000),
      edits: Array.from({ length: 10 }, () => edit({ path: "p".repeat(200), old_text: "😀".repeat(8_000), new_text: "😀".repeat(8_000) })),
    }))).not.toBeNull();
  });
});

describe("틀린 답 → null", () => {
  it.each<[string, unknown]>([
    ["null", null], ["글", "fix"], ["배열", [fix()]], ["모르는 칸", fix({ extra: 1 })], ["빠진 칸", { decision: "no_fix", reason: "까닭", edits: [] }],
    ["모르는 결정", fix({ decision: "FIX" })],
    ["까닭이 빔", fix({ reason: "" })], ["까닭에 보이는 글자가 없음", fix({ reason: " \u200B\n" })], ["까닭 2,001자", fix({ reason: "가".repeat(2_001) })],
    ["고침 0", fix({ edits: [] })], ["고침 11", fix({ edits: Array.from({ length: 11 }, () => edit()) })], ["고침이 배열이 아님", fix({ edits: { length: 1 } })],
    ["고침의 모르는 칸", fix({ edits: [edit({ mode: "100755" })] })], ["고침이 null", fix({ edits: [null] })],
    ["경로가 빔", fix({ edits: [edit({ path: "" })] })], ["경로 201자", fix({ edits: [edit({ path: "p".repeat(201) })] })],
    ["old_text 가 빔", fix({ edits: [edit({ old_text: "" })] })], ["old_text 8,001자", fix({ edits: [edit({ old_text: "a".repeat(8_001) })] })],
    ["new_text 8,001자", fix({ edits: [edit({ new_text: "a".repeat(8_001) })] })], ["new_text 가 글이 아님", fix({ edits: [edit({ new_text: null })] })],
    ["테스트가 빔", fix({ new_test: "" })], ["테스트가 공백뿐", fix({ new_test: "\n \n" })], ["테스트 12,001자", fix({ new_test: "a".repeat(12_001) })],
    ["짝 없는 서로게이트", fix({ edits: [edit({ new_text: "\uD800" })] })],
    ["no_fix 인데 고침이 있음", noFix({ edits: [edit()] })], ["no_fix 인데 테스트가 있음", noFix({ new_test: "def test_a(): pass" })],
  ])("%s", (_name, value) => {
    expect(parseFixAnswer(value)).toBeNull();
  });
});
