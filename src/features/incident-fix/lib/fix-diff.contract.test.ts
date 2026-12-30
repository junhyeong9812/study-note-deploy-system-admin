/** 화면용 diff — 사람이 올리기 전에 읽는 것이라 빠지거나 지어낸 줄이 있으면 안 된다.
 * 세 성질: `same`+`removed` = 옛 줄 · `same`+`added` = 새 줄 · 더한 수와 지운 수 = checkFixPatch 의 addedLines · removedLines.
 * 줄은 `\n` 으로 나누고, 글이 `\n` 으로 끝나면 마지막 빈 조각은 세지 않는다. 빈 글은 0줄이다(패치 검사와 같다). */
import { describe, expect, it } from "vitest";
import { lineDiff } from "@/features/incident-fix/lib/fix-diff";
import { checkFixPatch } from "@/features/incident-fix/lib/fix-patch-check";
import { VALIDATE_PATH, accepted, patchInput } from "@/features/incident-fix/lib/incident-fix-test-fakes";

function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/** 구현과 무관하게 다시 만든 최장 공통 부분 수열의 길이. */
function commonLength(before: readonly string[], after: readonly string[]): number {
  let previous = new Array<number>(after.length + 1).fill(0);
  for (const line of before) {
    const current = [0];
    for (let index = 0; index < after.length; index += 1) {
      current.push(line === after[index] ? previous[index] + 1 : Math.max(previous[index + 1], current[index]));
    }
    previous = current;
  }
  return previous[after.length];
}

/** 씨앗이 정해진 무작위 수 — 실패가 되풀이된다. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function randomText(random: () => number, alphabet: readonly string[], maximumLines: number): string {
  const lines = Array.from({ length: Math.floor(random() * (maximumLines + 1)) }, () => alphabet[Math.floor(random() * alphabet.length)]);
  return lines.join("\n") + (random() < 0.7 && lines.length > 0 ? "\n" : "");
}

/** 줄을 지우고 · 끼우고 · 바꾼 글 — 실제 수정처럼 대부분이 그대로다. */
function mutated(random: () => number, text: string, alphabet: readonly string[]): string {
  const lines = linesOf(text).flatMap((line) => {
    const choice = random();
    const other = alphabet[Math.floor(random() * alphabet.length)];
    if (choice < 0.1) return [];
    if (choice < 0.2) return [line, other];
    return choice < 0.3 ? [other] : [line];
  });
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** 성질을 모두 보고 더한 수와 지운 수를 돌려준다. */
function expectFaithful(before: string, after: string): { added: number; removed: number } {
  const rows = lineDiff(before, after);
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  const oldRows = rows.filter((row) => row.kind !== "added");
  const newRows = rows.filter((row) => row.kind !== "removed");
  expect(oldRows.map((row) => row.text)).toEqual(oldLines);
  expect(newRows.map((row) => row.text)).toEqual(newLines);
  expect(oldRows.map((row) => row.oldLine)).toEqual(oldLines.map((_line, index) => index + 1));
  expect(newRows.map((row) => row.newLine)).toEqual(newLines.map((_line, index) => index + 1));
  for (const row of rows) {
    expect(["same", "added", "removed"]).toContain(row.kind);
    if (row.kind === "added") expect(row.oldLine).toBeNull();
    if (row.kind === "removed") expect(row.newLine).toBeNull();
  }
  const added = rows.filter((row) => row.kind === "added").length;
  const removed = rows.filter((row) => row.kind === "removed").length;
  const common = commonLength(oldLines, newLines);
  expect({ added, removed }).toEqual({ added: newLines.length - common, removed: oldLines.length - common });
  return { added, removed };
}

describe("정해진 입력", () => {
  it("같은 글이면 모두 same 이고 줄 번호가 양쪽에 있다", () => {
    expect(lineDiff("a\nb\n", "a\nb\n")).toEqual([
      { kind: "same", oldLine: 1, newLine: 1, text: "a" }, { kind: "same", oldLine: 2, newLine: 2, text: "b" },
    ]);
  });

  it("가운데 줄을 지우면 뒤의 줄 번호가 어긋난 채로 실린다", () => {
    expect(lineDiff("a\nb\nc\n", "a\nc\n")).toEqual([
      { kind: "same", oldLine: 1, newLine: 1, text: "a" }, { kind: "removed", oldLine: 2, newLine: null, text: "b" }, { kind: "same", oldLine: 3, newLine: 2, text: "c" },
    ]);
  });

  it.each([
    ["파일을 비움 — 지운 줄뿐이다", "a\nb\n", "", 0, 2],
    ["빈 줄이 있던 파일을 비움", "a\n\nb\n", "", 0, 3],
    ["빈 글과 빈 글", "", "", 0, 0],
    ["모두 바뀜", "a\nb\n", "c\nd\n", 2, 2],
    ["빈 줄 하나를 더함", "a\nb\n", "a\n\nb\n", 1, 0],
    ["같은 줄이 되풀이됨", "x\nx\nx\n", "x\nx\n", 0, 1],
    ["두 줄이 자리를 맞바꿈", "a\nb\n", "b\na\n", 1, 1],
    ["끝 줄바꿈만 다르면 줄은 같다", "a\nb", "a\nb\n", 0, 0],
    ["줄 끝의 빈칸이 다르면 다른 줄이다", "a\n", "a \n", 1, 1],
    ["CR 은 줄의 글이다", "a\r\nb\n", "a\nb\n", 1, 1],
    ["U+2028 은 줄을 나누지 않는다", "a\u2028b\n", "a\u2028c\n", 1, 1],
    ["객체의 이름과 같은 줄", "constructor\n__proto__\n", "__proto__\ntoString\n", 1, 1],
  ])("%s", (_label, before, after, added, removed) => {
    expect(expectFaithful(before, after)).toEqual({ added, removed });
  });

  it("파일을 비우는 수정도 패치 검사와 같은 수다", () => {
    const before = "a = 1\n\nb = 2\n";
    const result = accepted(checkFixPatch(patchInput({ base: { [VALIDATE_PATH]: before }, edits: [{ path: VALIDATE_PATH, oldText: before, newText: "" }] })));
    expect(expectFaithful(before, "")).toEqual({ added: result.addedLines, removed: result.removedLines });
  });

  it("한도(120줄)를 넘는 차이도 줄이지 않고 모두 싣는다", () => {
    const text = (prefix: string) => Array.from({ length: 300 }, (_unused, index) => `${prefix}${index}\n`).join("");
    expect(expectFaithful(text("old"), text("new"))).toEqual({ added: 300, removed: 300 });
  });
});

describe("무작위 입력", () => {
  it("옛 줄과 새 줄을 되살리고 차이가 가장 작다", () => {
    const random = seededRandom(20_261_230);
    const alphabet = ["", "a", "b", "    return 1", "a ", "\ta", "한글", "😀", "a\r", "constructor"];
    for (let round = 0; round < 400; round += 1) {
      const before = randomText(random, alphabet, 14);
      expectFaithful(before, round % 2 === 0 ? randomText(random, alphabet, 14) : mutated(random, before, alphabet));
    }
  });

  it("더한 수와 지운 수가 패치 검사의 수와 같다", () => {
    const random = seededRandom(7);
    const alphabet = ["", "a = 1", "b = 2", "    return a", "}", "한글 = 3"];
    let compared = 0;
    for (let round = 0; round < 300; round += 1) {
      const before = randomText(random, alphabet, 40);
      const after = round % 3 === 0 ? randomText(random, alphabet, 40) : mutated(random, before, alphabet);
      if (before === "" || before === after) continue;
      const result = accepted(checkFixPatch(patchInput({ base: { [VALIDATE_PATH]: before }, edits: [{ path: VALIDATE_PATH, oldText: before, newText: after }] })));
      expect(expectFaithful(before, after)).toEqual({ added: result.addedLines, removed: result.removedLines });
      compared += 1;
    }
    expect(compared).toBeGreaterThan(200);
  });
});
