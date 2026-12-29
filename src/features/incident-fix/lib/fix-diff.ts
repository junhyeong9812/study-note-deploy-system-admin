/** 화면용 줄 비교(순수) — 줄을 나누는 법과 비교는 패치 검사의 것을 그대로 쓴다. 화면의 더한 수 · 지운 수가 검사의 것과 갈라지지 않게.
 * 단순화: 걸리는 메모리가 (바뀐 줄 수 × 전체 줄 수)에 비례한다. 패치 검사를 지난 내용(바뀐 줄 120까지)에만 쓴다 — 그 밖의 글을 견주게 되면 상한을 받는다. */
import { diffAddedLines, linesOf } from "@/features/incident-fix/lib/fix-patch-check";

export interface DiffLine {
  kind: "same" | "added" | "removed";
  /** 옛 줄 · 새 줄의 번호(1부터). 그쪽에 없는 줄이면 null */
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

/** same + removed 를 이으면 옛 줄, same + added 를 이으면 새 줄이다. 한 자리에서는 지운 줄이 더한 줄보다 앞선다.
 * 끝 줄바꿈의 차이는 줄에 드러나지 않는다(패치 검사의 end_newline 주의가 알린다). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  const addedLines = diffAddedLines(oldLines, newLines, oldLines.length + newLines.length) ?? [];   // 상한이 두 줄 수의 합이라 null 이 아니다
  const addedNumbers = new Set(addedLines.map(({ line }) => line));
  const diff: DiffLine[] = [];
  let oldIndex = 0;
  const removeUntil = (isEnd: () => boolean) => {
    for (; !isEnd(); oldIndex += 1) diff.push({ kind: "removed", oldLine: oldIndex + 1, newLine: null, text: oldLines[oldIndex] });
  };
  let waiting: DiffLine[] = [];   // 다음 같은 줄 앞의 지운 줄을 먼저 놓으려고 모아 둔 더한 줄
  newLines.forEach((text, index) => {
    if (addedNumbers.has(index + 1)) {
      waiting.push({ kind: "added", oldLine: null, newLine: index + 1, text });
      return;
    }
    removeUntil(() => oldLines[oldIndex] === text);   // 더하지 않은 새 줄은 옛 줄의 부분 수열이라 반드시 만난다
    diff.push(...waiting, { kind: "same", oldLine: oldIndex + 1, newLine: index + 1, text });
    waiting = [];
    oldIndex += 1;
  });
  removeUntil(() => oldIndex >= oldLines.length);
  diff.push(...waiting);
  return diff;
}
