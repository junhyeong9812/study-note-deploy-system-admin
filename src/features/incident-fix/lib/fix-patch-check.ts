/** 패치 검사 — 모델이 쓴 글이 공개 저장소로 나가기 전에 지나는 문(순수). 답을 받은 직후와 올리기 직전에 두 번 돈다.
 * 규칙은 FIX_PATCH_REJECTIONS 의 차례로 보고 처음 걸린 것 하나를 돌려준다. 한 규칙 안에서는 고침의 차례, 새 테스트는 마지막.
 * 거절에는 걸린 글자를 싣지 않는다. 경로도 기준에 있는 것이거나 코드가 정한 testPath 일 때만 싣는다(모델이 지은 글이 화면 · 로그로 가지 않게).
 * secret · evidence_leak 은 새는 글을 **거르는** 것이지 없음을 보장하지 않는다 — 끼워 넣거나 바꿔 쓴 글은 지난다. 마지막 겹은 diff 를 읽는 사람이다. */
import { maskForAnalysis } from "@/features/incident-analysis/lib/analysis-masking";
import type { FixAnswer, FixEdit } from "@/features/incident-fix/lib/fix-answer";
import { isEditablePath, type FixProfile } from "@/features/incident-fix/lib/fix-profile";

export const FIX_PATCH_REJECTIONS = ["path", "unreadable", "edit_mismatch", "no_change", "no_test", "too_large", "secret", "evidence_leak"] as const;
export type FixPatchRejection = (typeof FIX_PATCH_REJECTIONS)[number];

export interface FixPatchInput {
  profile: FixProfile;
  /** 읽기 목록의 경로 → 기준 커밋의 내용. 모델에게 보낸 것과 같다 */
  baseFiles: ReadonlyMap<string, string>;
  /** 기준 트리의 모든 파일 경로(이름만) */
  basePaths: readonly string[];
  answer: Extract<FixAnswer, { decision: "fix" }>;
  /** incidentTestPath 의 답 */
  testPath: string;
  /** 원인 · 대처법 · 근거의 글. 보내지 않은 근거도 넣는다 */
  analysisTexts: readonly string[];
}

export interface FixedFile {
  path: string;
  kind: "modified" | "added";
  content: string;
}

export type FixCautionKind = "import" | "environment" | "process" | "network" | "file" | "test_aware";
export interface FixCaution {
  kind: FixCautionKind;
  path: string;
  /** 새 파일의 줄(1부터) */
  line: number;
}

/** `ok` 는 "규칙에 걸리지 않았다"이지 "안전하다"가 아니다. `cautions` 가 비어도 같다 — 정해진 글자만 찾으므로
 * `getattr(__builtins__, 'ev' + 'al')` 처럼 돌려 쓴 코드는 주의 없이 지난다. 사람이 diff 를 읽는 겹을 대신하지 않는다. */
export type FixPatchResult =
  | { ok: true; files: FixedFile[]; addedLines: number; removedLines: number; cautions: FixCaution[] }
  | { ok: false; reason: FixPatchRejection; path: string | null };

const APP_FILES_MAXIMUM = 3;
const CHANGED_LINES_MAXIMUM = 120;
const TEST_LINES_MAXIMUM = 200;
const LINE_MAXIMUM_LENGTH = 300;
const LEAK_WINDOW_LENGTH = 20;
/** 탭 · 줄바꿈 밖의 제어 문자 · 서식 문자(방향 · 폭 없음) · 줄 구분. 짝 없는 서로게이트는 올릴 때 다른 글자로 바뀌므로 함께 막는다. */
const UNREADABLE_CHARACTER = /[^\P{Cc}\t\n]|[\p{Cf}\p{Cs}\u2028\u2029]/u;

interface AddedLine {
  text: string;
  /** 새 파일의 줄(1부터) */
  line: number;
}

interface CheckedFile extends FixedFile {
  addedLines: AddedLine[];
}

export function checkFixPatch(input: FixPatchInput): FixPatchResult {
  const { profile, baseFiles, basePaths, answer, testPath } = input;
  const { edits, newTest } = answer;
  const knownPaths = new Set([...basePaths, ...baseFiles.keys(), testPath]);
  const reject = (reason: FixPatchRejection, path: string | null): FixPatchResult => ({ ok: false, reason, path: path !== null && knownPaths.has(path) ? path : null });

  for (const { path } of edits) if (!isEditablePath(profile, path) || !baseFiles.has(path)) return reject("path", path);
  if (!isIncidentTestPath(profile, testPath) || holdsPath([...basePaths, ...baseFiles.keys()], testPath)) return reject("path", testPath);

  for (const { path, newText } of edits) if (UNREADABLE_CHARACTER.test(newText)) return reject("unreadable", path);
  if (UNREADABLE_CHARACTER.test(newTest)) return reject("unreadable", testPath);

  const placements = placeEdits(edits, baseFiles);
  if (!placements.ok) return reject("edit_mismatch", placements.path);

  if (edits.length === 0) return reject("no_change", null);
  const appFiles: (CheckedFile & { baseLines: string[]; lines: string[] })[] = [];
  for (const [path, placed] of placements.byPath) {   // 처음 나온 고침의 차례
    const base = baseFiles.get(path)!;
    const content = applyEdits(base, placed);
    if (content === base) return reject("no_change", path);
    const baseLines = linesOf(base);
    const lines = linesOf(content);
    appFiles.push({ path, kind: "modified", content, baseLines, lines, addedLines: addedLinesOf(baseLines, lines) });
  }

  const testLines = linesOf(newTest);
  if (!testLines.some((line) => line.search(profile.testDefinitionPattern) >= 0)) return reject("no_test", testPath);

  if (appFiles.length > APP_FILES_MAXIMUM) return reject("too_large", null);
  let changedLines = 0;
  let lineGrowth = 0;
  for (const { baseLines, lines } of appFiles) {
    const distance = lineDistance(baseLines, lines, CHANGED_LINES_MAXIMUM - changedLines);
    if (distance === null) return reject("too_large", null);
    changedLines += distance;
    lineGrowth += lines.length - baseLines.length;
  }
  const testFile: CheckedFile = {
    path: testPath, kind: "added", content: newTest.endsWith("\n") ? newTest : `${newTest}\n`,
    addedLines: testLines.map((text, index) => ({ text, line: index + 1 })),
  };
  const checkedFiles: CheckedFile[] = [...appFiles, testFile];   // 고침의 차례, 새 테스트는 마지막
  for (const file of checkedFiles) {
    if (file === testFile && testLines.length > TEST_LINES_MAXIMUM) return reject("too_large", testPath);
    if (file.addedLines.some(({ text }) => isLongerThan(text, LINE_MAXIMUM_LENGTH))) return reject("too_large", file.path);
  }

  const filesByPath = [...checkedFiles].sort((left, right) => (left.path < right.path ? -1 : 1));
  const addedText = filesByPath.map(addedTextOf).filter((text) => text !== null).join("\n");
  /** 이은 글이 걸렸을 때 까닭이 된 파일 — 하나만 떼어서는 걸리지 않으면(파일의 경계를 넘음) null. */
  const firstCaught = (isCaught: (text: string) => boolean): string | null => checkedFiles.find((file) => isCaught(addedTextOf(file) ?? ""))?.path ?? null;
  if (holdsSecret(addedText)) return reject("secret", firstCaught(holdsSecret));
  const leaksAnalysis = analysisLeakFinder(input.analysisTexts, baseFiles);
  if (leaksAnalysis(addedText)) return reject("evidence_leak", firstCaught(leaksAnalysis));

  return {
    ok: true,
    files: filesByPath.map(({ path, kind, content }) => ({ path, kind, content })),
    addedLines: (changedLines + lineGrowth) / 2,   // 더함 + 지움 = 거리 · 더함 − 지움 = 늘어난 줄
    removedLines: (changedLines - lineGrowth) / 2,
    cautions: filesByPath.flatMap(cautionsOf),
  };
}

// ── 경로 · 고침 ────────────────────────────────────────────

/** 코드가 지을 수 있는 이름인가 — fix-profile.ts 의 incidentTestPath 가 내는 꼴(문제 해시 · `_2` … `_9`). conftest.py 같은 이름은 자리가 맞아도 아니다. */
function isIncidentTestPath(profile: FixProfile, testPath: string): boolean {
  if (!testPath.startsWith(profile.testDirectory) || !testPath.endsWith(profile.testExtension)) return false;
  return /^test_incident_[0-9a-f]{12}(?:_[2-9])?$/.test(testPath.slice(profile.testDirectory.length, -profile.testExtension.length));
}

/** 대소문자만 다른 것도 같은 경로로 본다 — 대소문자를 가리지 않는 파일 시스템에서 기준의 테스트를 덮지 않게. */
function holdsPath(paths: readonly string[], wanted: string): boolean {
  return paths.some((path) => path.toLowerCase() === wanted.toLowerCase());
}

interface PlacedEdit {
  start: number;
  end: number;
  newText: string;
}

/** 고침마다 기준 파일에서의 자리. 정확히 한 번 나오지 않거나(겹쳐 나오는 것도 센다) 앞의 고침과 겹치면 그 경로로 실패한다. */
function placeEdits(edits: readonly FixEdit[], baseFiles: ReadonlyMap<string, string>): { ok: true; byPath: Map<string, PlacedEdit[]> } | { ok: false; path: string } {
  const byPath = new Map<string, PlacedEdit[]>();
  for (const { path, oldText, newText } of edits) {
    const base = baseFiles.get(path)!;
    const start = base.indexOf(oldText);
    if (start < 0 || base.indexOf(oldText, start + 1) >= 0) return { ok: false, path };
    const end = start + oldText.length;
    const placed = byPath.get(path) ?? [];
    if (placed.some((other) => start < other.end && other.start < end)) return { ok: false, path };
    byPath.set(path, [...placed, { start, end, newText }]);
  }
  return { ok: true, byPath };
}

function applyEdits(base: string, placed: readonly PlacedEdit[]): string {
  let content = "";
  let previous = 0;
  for (const { start, end, newText } of [...placed].sort((left, right) => left.start - right.start)) {
    content += base.slice(previous, start) + newText;
    previous = end;
  }
  return content + base.slice(previous);
}

// ── 줄 ───────────────────────────────────────────────────

/** `\n` 으로 나누고, 글이 `\n` 으로 끝나면 마지막 빈 조각은 세지 않는다. */
function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/** 줄의 글마다 기준에 있던 횟수를 넘는 만큼, 뒤에 나온 것부터 더해진 줄이다. */
function addedLinesOf(baseLines: readonly string[], lines: readonly string[]): AddedLine[] {
  const remaining = new Map<string, number>();
  for (const line of baseLines) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  const added: AddedLine[] = [];
  lines.forEach((text, index) => {
    const left = remaining.get(text) ?? 0;
    if (left > 0) remaining.set(text, left - 1);
    else added.push({ text, line: index + 1 });
  });
  return added;
}

/** 더한 줄 + 지운 줄의 수(= 옛 줄 수 + 새 줄 수 − 2·LCS). maximum 을 넘으면 null.
 * Myers 의 O(ND) — 거리가 maximum 을 넘는 순간 그치므로 줄이 아주 많은 답에서도 표(줄 수 × 줄 수)를 만들지 않는다. */
function lineDistance(baseLines: readonly string[], lines: readonly string[], maximum: number): number | null {
  const offset = maximum + 1;
  const furthest = new Int32Array(2 * maximum + 3);   // 대각선(옛 자리 − 새 자리)마다 가장 멀리 간 옛 자리
  const lastDiagonal = baseLines.length - lines.length;
  for (let distance = 0; distance <= maximum; distance += 1) {
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const fromAbove = furthest[offset + diagonal + 1];
      const fromLeft = furthest[offset + diagonal - 1] + 1;
      const down = diagonal === -distance || (diagonal !== distance && fromLeft <= fromAbove);
      let baseIndex = down ? fromAbove : fromLeft;
      while (baseIndex < baseLines.length && baseIndex - diagonal < lines.length && baseLines[baseIndex] === lines[baseIndex - diagonal]) baseIndex += 1;
      furthest[offset + diagonal] = baseIndex;
      if (diagonal === lastDiagonal && baseIndex >= baseLines.length) return distance;
    }
  }
  return null;
}

/** 코드 포인트로 maximum 자를 넘는가. */
function isLongerThan(text: string, maximum: number): boolean {
  return text.length > maximum && Array.from(text).length > maximum;
}

function addedTextOf(file: CheckedFile): string | null {
  return file.addedLines.length === 0 ? null : file.addedLines.map(({ text }) => text).join("\n");
}

// ── 비밀값 · 유출 ───────────────────────────────────────────

function holdsSecret(text: string): boolean {
  return Object.keys(maskForAnalysis(text).counts).length > 0;
}

/** 겹침에서 공백으로 보는 것 — 유니코드 공백(NBSP · 전각 빈칸 · 줄 구분) 전부와 서식 문자(폭 없는 글자 · BOM). */
const BLANKS = /[\p{White_Space}\p{Cf}]+/gu;
const FORMAT_CHARACTERS = /\p{Cf}+/gu;

/** 견주는 20자들. 서식 문자는 빈칸으로도, 없는 것으로도 본다 — 낱말 가운데의 폭 없는 글자를 빼고 옮긴 글도 잡게. */
function* windowsOf(text: string): Generator<string> {
  yield* windowsOfNormalized(text.replace(BLANKS, " "));
  const joined = text.replace(FORMAT_CHARACTERS, "");
  if (joined !== text) yield* windowsOfNormalized(joined.replace(BLANKS, " "));
}

/** 잇닿은 20자(코드 포인트)들. */
function* windowsOfNormalized(normalized: string): Generator<string> {
  const starts: number[] = [];   // 코드 포인트마다의 자리
  for (let index = 0; index < normalized.length; index += normalized.codePointAt(index)! > 0xffff ? 2 : 1) starts.push(index);
  starts.push(normalized.length);
  for (let index = 0; index + LEAK_WINDOW_LENGTH < starts.length; index += 1) yield normalized.slice(starts[index], starts[index + LEAK_WINDOW_LENGTH]);
}

/** 분석의 글에만 있고 기준 파일에는 없는 20자가 하나라도 든 글인가. */
function analysisLeakFinder(analysisTexts: readonly string[], baseFiles: ReadonlyMap<string, string>): (text: string) => boolean {
  const privateWindows = new Set<string>();
  for (const text of analysisTexts) for (const window of windowsOf(text)) privateWindows.add(window);
  for (const base of baseFiles.values()) for (const window of windowsOf(base)) privateWindows.delete(window);
  return (text) => {
    for (const window of windowsOf(text)) if (privateWindows.has(window)) return true;
    return false;
  };
}

// ── 주의 ─────────────────────────────────────────────────

/** 거절하지 않고 사람에게 보이는 것(형의 차례). 줄에 이 글이 있는가만 본다. */
const CAUTION_PATTERNS: readonly { kind: FixCautionKind; pattern: RegExp; appOnly?: true }[] = [
  { kind: "import", pattern: /^\s*(?:import\b|from\b.*\bimport\b)/ },
  { kind: "environment", pattern: /os\.environ|getenv/ },
  { kind: "process", pattern: /subprocess|os\.system|os\.exec|os\.spawn|eval\(|exec\(|__import__|compile\(/ },
  { kind: "network", pattern: /https?:\/\/|socket|httpx|requests|urllib/ },
  { kind: "file", pattern: /open\(|unlink|rmtree|write_text|write_bytes/ },
  { kind: "test_aware", pattern: /pytest|unittest|sys\.modules/i, appOnly: true },
];

function cautionsOf(file: CheckedFile): FixCaution[] {
  return file.addedLines.flatMap(({ text, line }) => CAUTION_PATTERNS
    .filter(({ pattern, appOnly }) => (file.kind === "modified" || !appOnly) && pattern.test(text))
    .map(({ kind }) => ({ kind, path: file.path, line })));
}
