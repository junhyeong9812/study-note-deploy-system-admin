/** 모델의 답을 받는 꼴 — 하나라도 틀리면 null 이고 던지지 않는다. 고쳐 쓰거나 잘라 내지 않는다.
 * 계약: 설계(2026-12-24 incident-fix-pr) 부록 가.3. 길이는 코드 포인트로 센다. */
import { describe, expect, it } from "vitest";
import { parseFixAnswer } from "@/features/incident-fix/lib/fix-answer";

const validEdit = (changes: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ path: "wrapper/src/app/api.py", old_text: "a = 1", new_text: "a = 2", ...changes });
const validFix = (changes: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ decision: "fix", reason: "값이 틀렸다", edits: [validEdit()], new_test: "def test_a():\n    assert True\n", ...changes });
const validNoFix = (changes: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ decision: "no_fix", reason: "근거가 모자란다", edits: [], new_test: "", ...changes });
const without = (value: Record<string, unknown>, name: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== name));
const editsOf = (count: number) => Array.from({ length: count }, () => validEdit());

function nestedObject(depth: number): unknown {
  let value: unknown = "끝";
  for (let level = 0; level < depth; level += 1) value = level % 2 === 0 ? { reason: value } : [value];
  return value;
}

describe("맞는 답", () => {
  it("fix — 이름만 낙타 꼴로 바뀌고 글은 글자까지 그대로다", () => {
    const oldText = "\tif a:\r\n  \u00A0**굵게** <b>\u202E";
    expect(parseFixAnswer(validFix({ edits: [validEdit({ old_text: oldText, new_text: "" }), validEdit()] }))).toEqual({
      decision: "fix", reason: "값이 틀렸다",
      edits: [
        { path: "wrapper/src/app/api.py", oldText, newText: "" },
        { path: "wrapper/src/app/api.py", oldText: "a = 1", newText: "a = 2" },
      ],
      newTest: "def test_a():\n    assert True\n",
    });
  });

  it("no_fix — 까닭만 남는다", () => {
    expect(parseFixAnswer(validNoFix())).toEqual({ decision: "no_fix", reason: "근거가 모자란다" });
  });

  it.each([
    ["reason 1자", validFix({ reason: "가" })], ["reason 2,000자", validFix({ reason: "가".repeat(2000) })],
    ["reason 이모지 2,000자", validNoFix({ reason: "😀".repeat(2000) })],
    ["edits 10개", validFix({ edits: editsOf(10) })],
    ["path 200자", validFix({ edits: [validEdit({ path: "p".repeat(200) })] })],
    ["old_text 1자(공백이라도)", validFix({ edits: [validEdit({ old_text: " " })] })],
    ["old_text 8,000자", validFix({ edits: [validEdit({ old_text: "가".repeat(8000) })] })],
    ["new_text 0자", validFix({ edits: [validEdit({ new_text: "" })] })],
    ["new_text 이모지 8,000자", validFix({ edits: [validEdit({ new_text: "😀".repeat(8000) })] })],
    ["new_test 12,000자", validFix({ new_test: "t".repeat(12000) })],
    ["new_test 이모지 12,000자", validFix({ new_test: "😀".repeat(12000) })],
  ])("경계 안쪽 — %s", (_label, value) => {
    expect(parseFixAnswer(value)).not.toBeNull();
  });

  it("경로의 판정은 여기서 하지 않는다 — 꼴만 본다", () => {
    expect(parseFixAnswer(validFix({ edits: [validEdit({ path: "../../etc/passwd" })] }))).toMatchObject({ edits: [{ path: "../../etc/passwd" }] });
  });
});

describe("틀린 답은 null", () => {
  it.each<[string, unknown]>([
    ["null", null], ["undefined", undefined], ["글", JSON.stringify(validFix())], ["수", 1], ["참", true], ["배열", [validFix()]], ["빈 객체", {}],
    ["decision 이 빠짐", without(validFix(), "decision")], ["reason 이 빠짐", without(validFix(), "reason")],
    ["edits 가 빠짐", without(validFix(), "edits")], ["new_test 가 빠짐", without(validFix(), "new_test")],
    ["no_fix 에 edits 가 빠짐", without(validNoFix(), "edits")], ["no_fix 에 new_test 가 빠짐", without(validNoFix(), "new_test")],
    ["모르는 칸", validFix({ extra: "x" })], ["새 테스트의 이름을 정하려는 칸", validFix({ test_path: "wrapper/src/test/conftest.py" })],
    ["낙타 꼴의 이름", { ...without(validFix(), "new_test"), newTest: "def test_a(): pass" }],
    ["__proto__ 라는 칸", JSON.parse(JSON.stringify(validFix()).replace("{", '{"__proto__":{"x":1},'))],
    ["decision 목록 밖", validFix({ decision: "maybe" })], ["decision 대문자", validFix({ decision: "FIX" })], ["decision 이 물려받은 이름", validFix({ decision: "constructor" })],
    ["decision 이 배열", validFix({ decision: ["fix"] })],
    ["reason 빈 글", validFix({ reason: "" })], ["reason 2,001자", validFix({ reason: "가".repeat(2001) })], ["reason 이모지 2,001자", validFix({ reason: "😀".repeat(2001) })],
    ["reason 공백만", validFix({ reason: " \t\n\u3000" })], ["reason 보이지 않는 글자만", validNoFix({ reason: "\u200B\u202E\u0007" })],
    ["reason 이 수", validFix({ reason: 1 })], ["reason 의 짝 없는 서로게이트", validFix({ reason: "가\uD800" })],
    ["fix 인데 edits 0개", validFix({ edits: [] })], ["edits 11개", validFix({ edits: editsOf(11) })], ["no_fix 인데 edits 1개", validNoFix({ edits: editsOf(1) })],
    ["edits 가 글", validFix({ edits: "a" })], ["edits 가 null", validFix({ edits: null })], ["edits 가 객체", validFix({ edits: { 0: validEdit(), length: 1 } })],
    ["edits 의 원소가 null", validFix({ edits: [null] })], ["edits 의 원소가 글", validFix({ edits: ["a"] })], ["edits 의 원소가 배열", validFix({ edits: [["a", "b", "c"]] })],
    ["두 번째 원소만 틀림", validFix({ edits: [validEdit(), validEdit({ old_text: "" })] })],
    ["원소에 모르는 칸", validFix({ edits: [validEdit({ mode: "100755" })] })], ["원소에 path 가 빠짐", validFix({ edits: [without(validEdit(), "path")] })],
    ["원소에 old_text 가 빠짐", validFix({ edits: [without(validEdit(), "old_text")] })], ["원소에 new_text 가 빠짐", validFix({ edits: [without(validEdit(), "new_text")] })],
    ["path 빈 글", validFix({ edits: [validEdit({ path: "" })] })], ["path 201자", validFix({ edits: [validEdit({ path: "p".repeat(201) })] })], ["path 가 수", validFix({ edits: [validEdit({ path: 1 })] })],
    ["old_text 빈 글", validFix({ edits: [validEdit({ old_text: "" })] })], ["old_text 8,001자", validFix({ edits: [validEdit({ old_text: "o".repeat(8001) })] })],
    ["new_text 8,001자", validFix({ edits: [validEdit({ new_text: "n".repeat(8001) })] })], ["new_text 가 null", validFix({ edits: [validEdit({ new_text: null })] })],
    ["path 의 짝 없는 서로게이트", validFix({ edits: [validEdit({ path: "a\uDC00" })] })], ["old_text 의 짝 없는 서로게이트", validFix({ edits: [validEdit({ old_text: "a\uD83D" })] })],
    ["new_text 의 짝 없는 서로게이트", validFix({ edits: [validEdit({ new_text: "\uDE00a" })] })],
    ["fix 인데 new_test 빈 글", validFix({ new_test: "" })], ["new_test 공백만", validFix({ new_test: " \n\t" })], ["new_test 12,001자", validFix({ new_test: "t".repeat(12001) })],
    ["new_test 의 짝 없는 서로게이트", validFix({ new_test: "def test_a(): '\uD800'" })], ["new_test 가 배열", validFix({ new_test: ["def test_a(): pass"] })],
    ["no_fix 인데 new_test 에 글", validNoFix({ new_test: "def test_a(): pass" })], ["no_fix 인데 new_test 가 공백", validNoFix({ new_test: " " })],
  ])("%s", (_label, value) => {
    expect(parseFixAnswer(value)).toBeNull();
  });

  it("매우 깊은 객체 — 던지지 않는다", () => {
    const deep = nestedObject(200_000);
    for (const value of [deep, validFix({ reason: deep }), validFix({ edits: deep }), validFix({ edits: [deep] }), validFix({ new_test: deep }), validFix({ extra: deep })]) {
      expect(parseFixAnswer(value) === null).toBe(true);   // 깊은 값을 실패 메시지로 그리지 않게 참 · 거짓만 본다
    }
  });

  it("매우 긴 글과 매우 긴 배열 — 던지지 않는다", () => {
    const long = "가".repeat(3_000_000);
    for (const value of [validFix({ reason: long }), validFix({ edits: [validEdit({ new_text: long })] }), validFix({ new_test: long }), validFix({ edits: editsOf(200_000) })]) {
      expect(parseFixAnswer(value) === null).toBe(true);
    }
  });
});

it("받은 값을 바꾸지 않는다", () => {
  const value = validFix();
  const before = structuredClone(value);
  (value.edits as Record<string, unknown>[]).forEach((item) => Object.freeze(item));
  Object.freeze(value.edits);
  expect(parseFixAnswer(Object.freeze(value))).not.toBeNull();
  expect(value).toEqual(before);
});
