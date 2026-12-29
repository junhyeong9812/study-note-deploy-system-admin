/** 화면용 줄 비교의 세 성질: 옛 줄이 되살아난다 · 새 줄이 되살아난다 · 수가 패치 검사와 같다. */
import { describe, expect, it } from "vitest";
import { lineDiff, type DiffLine } from "@/features/incident-fix/lib/fix-diff";
import { checkFixPatch, linesOf } from "@/features/incident-fix/lib/fix-patch-check";
import { API_PATH, accepted, edit, patchInput } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const textsOf = (diff: DiffLine[], ...kinds: DiffLine["kind"][]) => diff.filter(({ kind }) => kinds.includes(kind)).map(({ text }) => text);
const numbersOf = (lines: (number | null)[]) => lines.filter((line) => line !== null);

function expectFaithful(before: string, after: string): DiffLine[] {
  const diff = lineDiff(before, after);
  expect(textsOf(diff, "same", "removed")).toEqual(linesOf(before));
  expect(textsOf(diff, "same", "added")).toEqual(linesOf(after));
  expect(numbersOf(diff.map(({ oldLine }) => oldLine))).toEqual(linesOf(before).map((_text, index) => index + 1));
  expect(numbersOf(diff.map(({ newLine }) => newLine))).toEqual(linesOf(after).map((_text, index) => index + 1));
  for (const { kind, oldLine, newLine } of diff) expect([oldLine === null, newLine === null]).toEqual([kind === "added", kind === "removed"]);
  return diff;
}

describe("lineDiff", () => {
  it("한 줄을 바꾸면 지운 줄 다음에 더한 줄이다", () => {
    expect(lineDiff("a\nb\nc\n", "a\nB\nc\n")).toEqual([
      { kind: "same", oldLine: 1, newLine: 1, text: "a" }, { kind: "removed", oldLine: 2, newLine: null, text: "b" },
      { kind: "added", oldLine: null, newLine: 2, text: "B" }, { kind: "same", oldLine: 3, newLine: 3, text: "c" },
    ]);
  });

  it("같은 글이면 모두 same 이고, 끝 줄바꿈의 차이는 줄에 드러나지 않는다", () => {
    expect(textsOf(expectFaithful("a\nb\n", "a\nb"), "same")).toEqual(["a", "b"]);
  });

  it("짧은 글의 모든 짝에서 옛 줄과 새 줄이 되살아나고 수가 패치 검사와 같다", () => {
    const texts = [0, 1, 2, 3, 4].flatMap((length) => Array.from({ length: 3 ** length }, (_unused, seed) =>
      Array.from({ length }, (_empty, position) => `${"xy "[Math.floor(seed / 3 ** position) % 3]}\n`).join("")));
    let compared = 0;
    for (const before of texts) {
      for (const after of texts) {
        const diff = expectFaithful(before, after);
        if (before === "" || before === after) continue;   // 빈 파일은 고칠 자리가 없고, 같은 내용은 거절된다
        const { addedLines, removedLines } = accepted(checkFixPatch(patchInput({ base: { [API_PATH]: before }, edits: [edit(API_PATH, before, after)] })));
        expect([textsOf(diff, "added").length, textsOf(diff, "removed").length]).toEqual([addedLines, removedLines]);
        compared += 1;
      }
    }
    expect(compared).toBe(120 * 120);
  });
});
