/** 패치 검사 — 모델이 쓴 글이 공개 저장소로 나가기 전에 지나는 문(순수). 답을 받은 직후와 올리기 직전에 두 번 돈다.
 * 규칙은 FIX_PATCH_REJECTIONS 의 차례로 보고 처음 걸린 것 하나를 돌려준다. 한 규칙 안에서는 고침의 차례, 새 테스트는 마지막.
 * 거절에는 걸린 글자를 싣지 않는다. 경로도 기준에 있는 것이거나 코드가 정한 testPath 일 때만 싣는다(모델이 지은 글이 화면 · 로그로 가지 않게).
 * secret · evidence_leak 은 새는 글을 **거르는** 것이지 없음을 보장하지 않는다 — 끼워 넣거나 바꿔 쓴 글은 지난다. 마지막 겹은 diff 를 읽는 사람이다. */
import { maskForAnalysis } from "@/features/incident-analysis/lib/analysis-masking";
import type { FixAnswer, FixEdit } from "@/features/incident-fix/lib/fix-answer";
import { isEditablePath, type FixProfile } from "@/features/incident-fix/lib/fix-profile";

export const FIX_PATCH_REJECTIONS = ["path", "unreadable", "edit_mismatch", "no_change", "no_test", "test_control", "too_large", "secret", "evidence_leak"] as const;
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

export interface FixCaution {
  kind: FixCautionKind;
  path: string;
  /** 새 파일의 줄(1부터) */
  line: number;
}

export type FixCautionKind = "import" | "environment" | "process" | "network" | "file" | "test_aware" | "test_control" | "wide_blank" | "special_blank" | "trailing_blank" | "right_to_left" | "end_newline";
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
/** 탭 · 줄바꿈 밖의 제어 문자 · 서식 문자(방향 · 폭 없음) · 줄 구분 · 보이지 않는 글자(이형 선택자 · 한글 채움 글자 · 빈 점자 — 이모지에 붙는 U+FE0F 도).
 * 짝 없는 서로게이트는 올릴 때 다른 글자로 바뀌므로 함께 막는다. */
const UNREADABLE_CHARACTER = /[^\P{Cc}\t\n]|[\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;
/** Python 의 인코딩 선언(PEP 263 — 첫 두 줄에서만 뜻이 있다). 선언이 있으면 주석의 `\u000a` 가 줄바꿈이 되는 등 읽히는 글과 도는 코드가 달라진다. */
const ENCODING_DECLARATION = /^\uFEFF?[ \t\f]*#.*?coding[:=][ \t]*[-\w.]+/;
/** 새 테스트가 pytest 의 확장 자리를 쓰는 글. 그 자리에서는 파일 하나로 다른 테스트를 모두 끌 수 있다. 낱말의 경계는 유니코드로 본다(`\b` 는 한글을 낱말로 보지 않는다).
 * 낱말 목록은 근본이 아니다 — `globals()['pytest_' + 'plugins']` 처럼 돌려 쓰면 지난다. 근본은 기존 테스트를 새 테스트와 다른 프로세스로 돌리는 PR 검사다. */
const PYTEST_EXTENSION = /pytest_plugins|def[\s\\]+pytest_|(?<![\p{L}\p{M}\p{N}_])_pytest/u;

export interface AddedLine {
  text: string;
  /** 새 파일의 줄(1부터) */
  line: number;
}

interface CheckedFile extends FixedFile {
  /** 기준에 없던 글의 줄 — 크기 · 비밀값 · 유출이 본다 */
  addedLines: AddedLine[];
  /** 더한 줄과 자리를 옮긴 줄 — 주의가 본다 */
  diffLines: AddedLine[];
  /** 끝 줄바꿈이 기준과 달라졌는가 */
  endNewlineChanged: boolean;
}

export function checkFixPatch(input: FixPatchInput): FixPatchResult {
  const { profile, baseFiles, basePaths, answer, testPath } = input;
  const { edits, newTest } = answer;
  const knownPaths = new Set([...basePaths, ...baseFiles.keys(), testPath]);
  const reject = (reason: FixPatchRejection, path: string | null): FixPatchResult => ({ ok: false, reason, path: path !== null && knownPaths.has(path) ? path : null });

  for (const { path } of edits) if (!isEditablePath(profile, path) || !baseFiles.has(path)) return reject("path", path);
  if (!isIncidentTestPath(profile, testPath) || holdsPath([...basePaths, ...baseFiles.keys()], testPath)) return reject("path", testPath);

  const placements = placeEdits(edits, baseFiles);
  /** 고친 뒤의 내용(처음 나온 고침의 차례). 자리를 찾지 못했으면 비어 있다 — 아래에서 edit_mismatch 가 된다. */
  const contents = new Map(placements.ok ? [...placements.byPath].map(([path, placed]) => [path, applyEdits(baseFiles.get(path)!, placed)] as const) : []);
  for (const { path, newText } of edits) {
    // CR 이 든 기준 파일은 줄을 세는 법과 화면이 Python 과 어긋난다. 인코딩 선언은 기준에 이미 있던 것이라도 거절한다
    if (UNREADABLE_CHARACTER.test(newText) || baseFiles.get(path)!.includes("\r") || declaresEncoding(contents.get(path) ?? "")) return reject("unreadable", path);
  }
  if (UNREADABLE_CHARACTER.test(newTest) || declaresEncoding(newTest)) return reject("unreadable", testPath);

  if (!placements.ok) return reject("edit_mismatch", placements.path);

  if (edits.length === 0) return reject("no_change", null);
  for (const [path, content] of contents) if (content === baseFiles.get(path)) return reject("no_change", path);

  const testLines = linesOf(newTest);
  if (!testLines.some((line) => line.search(profile.testDefinitionPattern) >= 0)) return reject("no_test", testPath);

  if (PYTEST_EXTENSION.test(newTest) || PYTEST_EXTENSION.test(newTest.normalize("NFKC"))) return reject("test_control", testPath);   // Python 은 이름을 NFKC 로 읽는다

  if (contents.size > APP_FILES_MAXIMUM) return reject("too_large", null);
  const appFiles: CheckedFile[] = [];
  let addedCount = 0;
  let removedCount = 0;
  for (const [path, content] of contents) {
    const base = baseFiles.get(path)!;
    const baseLines = linesOf(base);
    const lines = linesOf(content);
    const forward = diffAddedLines(baseLines, lines, CHANGED_LINES_MAXIMUM - addedCount - removedCount);
    if (forward === null) return reject("too_large", null);
    addedCount += forward.length;
    removedCount += baseLines.length - (lines.length - forward.length);
    appFiles.push({
      path, kind: "modified", content, addedLines: addedLinesOf(baseLines, lines), diffLines: movedOrAddedLines(baseLines, lines, forward, CHANGED_LINES_MAXIMUM),
      endNewlineChanged: content !== "" && base.endsWith("\n") !== content.endsWith("\n"),   // 비게 되는 파일은 줄이 없다 — 화면이 비게 된다고 따로 적는다
    });
  }
  const allTestLines = testLines.map((text, index) => ({ text, line: index + 1 }));
  const testFile: CheckedFile = {
    path: testPath, kind: "added", content: newTest.endsWith("\n") ? newTest : `${newTest}\n`, addedLines: allTestLines, diffLines: allTestLines, endNewlineChanged: false,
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
    addedLines: addedCount,
    removedLines: removedCount,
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

/** 첫 두 줄에 Python 의 인코딩 선언이 있는가. */
function declaresEncoding(content: string): boolean {
  return content.split("\n", 2).some((line) => ENCODING_DECLARATION.test(line));
}

// ── 줄 ───────────────────────────────────────────────────

/** `\n` 으로 나누고, 글이 `\n` 으로 끝나면 마지막 빈 조각은 세지 않는다. 빈 글은 0줄이다. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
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

/** 최장 공통 부분 수열에 들지 않는 새 줄(= diff 가 더한 줄). 더한 줄과 지운 줄의 합이 maximum 을 넘으면 null.
 * Myers 의 O(ND) — 합이 maximum 을 넘는 순간 그치므로 줄이 아주 많은 답에서도 표(줄 수 × 줄 수)를 만들지 않는다.
 * 답이 여럿이면(두 줄이 자리를 바꿈) 그 가운데 하나다 — 옮긴 줄을 빠짐없이 보려면 movedOrAddedLines 를 쓴다. */
export function diffAddedLines(baseLines: readonly string[], lines: readonly string[], maximum: number): AddedLine[] | null {
  const offset = maximum + 1;
  const furthest = new Int32Array(2 * maximum + 3);   // 대각선(옛 자리 − 새 자리)마다 가장 멀리 간 옛 자리
  const earlier: Int32Array[] = [];   // 합이 distance 일 때를 셈하기 직전의 furthest — 길을 되짚는 데 쓴다
  const lastDiagonal = baseLines.length - lines.length;
  for (let distance = 0; distance <= maximum; distance += 1) {
    earlier.push(furthest.slice());
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down = comesFromAbove(furthest, offset + diagonal, diagonal, distance);
      let baseIndex = down ? furthest[offset + diagonal + 1] : furthest[offset + diagonal - 1] + 1;
      while (baseIndex < baseLines.length && baseIndex - diagonal < lines.length && baseLines[baseIndex] === lines[baseIndex - diagonal]) baseIndex += 1;
      furthest[offset + diagonal] = baseIndex;
      if (diagonal === lastDiagonal && baseIndex >= baseLines.length) return tracedAddedLines(earlier, offset, lastDiagonal, lines);
    }
  }
  return null;
}

/** 더한 줄과 자리를 옮긴 줄. 두 줄이 자리를 바꾸면 최장 공통 부분 수열은 한쪽만 옮긴 것으로 보므로, 뒤에서부터 맞춘 것을 합쳐 둘 다 본다
 * (위험한 줄을 옆줄과 맞바꿔 옆줄만 드러나게 하지 못하게). maximum 은 앞에서 맞춘 합 이상이어야 한다 — 합은 방향과 무관하다. */
function movedOrAddedLines(baseLines: readonly string[], lines: readonly string[], forward: readonly AddedLine[], maximum: number): AddedLine[] {
  const backward = diffAddedLines([...baseLines].reverse(), [...lines].reverse(), maximum) ?? [];
  const numbers = new Set([...forward.map(({ line }) => line), ...backward.map(({ line }) => lines.length + 1 - line)]);
  return [...numbers].sort((left, right) => left - right).map((line) => ({ text: lines[line - 1], line }));
}

/** 이 대각선의 가장 먼 자리가 새 줄을 더해서(위에서) 온 것인가, 옛 줄을 지워서(왼쪽에서) 온 것인가. */
function comesFromAbove(furthest: Int32Array, index: number, diagonal: number, distance: number): boolean {
  return diagonal === -distance || (diagonal !== distance && furthest[index - 1] < furthest[index + 1]);
}

/** 끝에서부터 길을 되짚어 더한 줄을 모은다. */
function tracedAddedLines(earlier: readonly Int32Array[], offset: number, lastDiagonal: number, lines: readonly string[]): AddedLine[] {
  const added: AddedLine[] = [];
  let diagonal = lastDiagonal;
  for (let distance = earlier.length - 1; distance > 0; distance -= 1) {
    const furthest = earlier[distance];
    if (!comesFromAbove(furthest, offset + diagonal, diagonal, distance)) {
      diagonal -= 1;
      continue;
    }
    diagonal += 1;
    const lineIndex = furthest[offset + diagonal] - diagonal;   // 더하기 직전의 새 자리
    added.push({ text: lines[lineIndex], line: lineIndex + 1 });
  }
  return added.reverse();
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

/** 겹침에서 공백으로 보는 것 — 유니코드 공백(NBSP · 전각 빈칸 · 줄 구분) 전부와 보이지 않는 글자(폭 없는 글자 · BOM · 이형 선택자). */
const BLANKS = /[\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]+/gu;
const INVISIBLE_CHARACTERS = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]+/gu;

/** 견주는 20자들. 보이지 않는 글자는 빈칸으로도, 없는 것으로도 본다 — 낱말 가운데의 폭 없는 글자를 빼고 옮긴 글도 잡게. */
function* windowsOf(text: string): Generator<string> {
  yield* windowsOfNormalized(text.replace(BLANKS, " "));
  const joined = text.replace(INVISIBLE_CHARACTERS, "");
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

/** 거절하지 않고 사람에게 보이는 것(형의 차례). 줄에 이 글이 있는가만 본다 — 낱말 목록이라 돌려 쓰면 지난다.
 * Python 은 점의 둘레와 여는 괄호 앞의 빈칸을 허락한다(`os . environ` · `open (…)`). 줄 하나씩 보므로 줄을 나눠 쓴 것은 지난다. */
const CAUTION_PATTERNS: readonly { kind: FixCautionKind; pattern: RegExp; appOnly?: true }[] = [
  { kind: "import", pattern: /^\s*(?:import|from(?![\p{L}\p{M}\p{N}_]).*(?<![\p{L}\p{M}\p{N}_])import)(?![\p{L}\p{M}\p{N}_])/u },
  { kind: "environment", pattern: /os\s*\.\s*environ|getenv/ },
  { kind: "process", pattern: /subprocess|os\s*\.\s*(?:system|exec|spawn)|(?:eval|exec|compile)\s*\(|__import__/ },
  { kind: "network", pattern: /https?:\/\/|socket|httpx|requests|urllib/ },
  { kind: "file", pattern: /open\s*\(|unlink|rmtree|write_text|write_bytes/ },
  { kind: "test_aware", pattern: /pytest|unittest|sys\s*\.\s*modules/i, appOnly: true },
  { kind: "test_control", pattern: /os\s*\.\s*_exit|sys\s*\.\s*(?:exit|modules)|SystemExit|atexit|signal|pytest\s*\.\s*(?:exit|Function|Item|Module)|session\s*\.\s*items|pluginmanager|request\s*\.\s*(?:session|config)/ },
];
/** 이어진 빈칸이 이만큼이면 뒤의 코드가 화면 밖으로 밀릴 수 있다(탭은 여덟 칸으로 센다). */
const WIDE_BLANK = /\p{White_Space}{40}/u;
const TAB_WIDTH = 8;
/** ASCII 가 아닌 공백(NBSP · 전각 빈칸) — 화면에서는 보통의 빈칸과 같아 보이지만 Python 에서는 다른 글자다. */
export const SPECIAL_BLANKS = /[^\P{White_Space}\u0000-\u007F]/gu;
export const TRAILING_BLANK = /\p{White_Space}+$/u;
/** 오른쪽에서 왼쪽으로 쓰는 글자(Bidi_Class R · AL · AN)가 있는 구역 — 정규식에 그 성질이 없어 구역으로 적는다. 구역 안의 부호 · 숫자 몇도 함께 걸린다. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

function cautionsOf(file: CheckedFile): FixCaution[] {
  const { path } = file;
  const cautions = file.diffLines.flatMap(({ text, line }): FixCaution[] => {
    const normalized = text.normalize("NFKC");   // Python 은 전각 · 수학 글자로 쓴 이름도 같은 이름으로 읽는다
    const kinds = CAUTION_PATTERNS
      .filter(({ pattern, appOnly }) => (file.kind === "modified" || !appOnly) && (pattern.test(text) || pattern.test(normalized)))
      .map(({ kind }) => kind);
    if (WIDE_BLANK.test(text.replaceAll("\t", " ".repeat(TAB_WIDTH)))) kinds.push("wide_blank");
    if (text.search(SPECIAL_BLANKS) >= 0) kinds.push("special_blank");
    if (TRAILING_BLANK.test(text)) kinds.push("trailing_blank");
    if (RIGHT_TO_LEFT.test(text)) kinds.push("right_to_left");
    return kinds.map((kind) => ({ kind, path, line }));
  });
  if (file.endNewlineChanged) cautions.push({ kind: "end_newline", path, line: linesOf(file.content).length });   // 줄의 수에는 드러나지 않는 차이
  return cautions;
}
