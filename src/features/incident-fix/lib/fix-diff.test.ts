/** 한 자리에서 지운 줄과 더한 줄의 차례. 되살림과 수는 fix-diff.contract.test.ts 가 본다. */
import { expect, it } from "vitest";
import { lineDiff } from "@/features/incident-fix/lib/fix-diff";

it("바뀐 자리마다 지운 줄을 모두 보인 다음에 더한 줄을 보인다 — 글의 끝에서도 같다", () => {
  const rows = lineDiff("a\nb1\nb2\nc\nd\n", "a\nB1\nB2\nc\nD\n");
  expect(rows.map(({ kind, text }) => `${kind} ${text}`)).toEqual([
    "same a", "removed b1", "removed b2", "added B1", "added B2", "same c", "removed d", "added D",
  ]);
});
