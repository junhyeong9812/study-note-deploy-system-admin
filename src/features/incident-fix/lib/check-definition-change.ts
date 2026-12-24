/** PR 이 "무엇을 검사하는가"를 바꾸는가(순수) — 워크플로 · 검사 이미지 · 테스트 설정 · 이미 있는 테스트를 건드린 PR 의 초록은 믿을 수 없다. 승인은 `clear` 일 때만 열린다.
 * 새로 더한 테스트 파일은 `clear` 다 — 그 내용이 다른 테스트를 끄는지는 여기서 보지 못한다(fix-patch-check.ts 의 test_control).
 * 바뀐 파일의 목록을 다 읽지 못했거나 뜻을 모르면 `unknown` 이다. `blocked` 가 앞선다 — 까닭이 더 분명하다. */
import type { FixProfile } from "@/features/incident-fix/lib/fix-profile";

export interface ChangedFile {
  filename: string;
  status: string;
  previousFilename?: string;
}

export interface CheckDefinitionInput {
  /** PR 의 바뀐 파일 목록(모든 쪽을 이은 것) */
  files: readonly ChangedFile[];
  /** PR 응답의 changed_files */
  changedFilesCount: number;
  profile: Pick<FixProfile, "checkPaths" | "checkNames" | "testDirectory">;
  /** 기준의 .github/ 아래에 모드 120000 이 있는가 */
  baseGithubHasSymlink: boolean;
}

export type CheckDefinitionVerdict =
  | { verdict: "clear" }
  | { verdict: "blocked"; paths: string[] }
  | { verdict: "unknown"; reason: "file_list_incomplete" | "unreadable_path" | "unknown_status" | "previous_name_missing" | "github_symlink" };

/** GitHub 가 PR 의 파일 목록으로 주는 상한 — 닿으면 잘렸을 수 있다. */
const FILE_LIST_LIMIT = 3_000;
const KNOWN_STATUSES: ReadonlySet<string> = new Set(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]);
const STATUSES_WITH_PREVIOUS_NAME: ReadonlySet<string> = new Set(["renamed", "copied"]);

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (upper) => upper.toLowerCase());
}

/** 이 파일이 가진 이름들. 빈 옛 이름은 "없음"으로 본다 — 있어야 하는데 없는 것은 previous_name_missing 이 맡는다. */
function namesOf({ filename, previousFilename }: ChangedFile): string[] {
  return previousFilename ? [filename, previousFilename] : [filename];
}

/** 역빗금 · 제어 문자 · 보이지 않는 글자 — 화면에서 다른 이름으로 읽히므로 그 목록을 믿지 않는다. */
const UNREADABLE_PATH_CHARACTER = /[\\\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;

function isReadablePath(path: string): boolean {
  return !UNREADABLE_PATH_CHARACTER.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function checkDefinitionVerdict(input: CheckDefinitionInput): CheckDefinitionVerdict {
  const { files, changedFilesCount, profile, baseGithubHasSymlink } = input;
  const checkPaths = new Set(profile.checkPaths.map(asciiLower));
  const checkNames = new Set(profile.checkNames.map(asciiLower));
  const definesCheck = (path: string): boolean => {
    const lowered = asciiLower(path);
    // `.github` 자체(폴더를 링크나 파일로 바꿈)도 아래의 것과 같이 본다
    return lowered === ".github" || lowered.startsWith(".github/") || checkPaths.has(lowered) || checkNames.has(lowered.slice(lowered.lastIndexOf("/") + 1));
  };

  const testDirectory = asciiLower(profile.testDirectory);
  /** 이미 있는 테스트를 고치거나 지우거나 옮겼는가 — 더하는 것만 된다. */
  const changesTest = (status: string, path: string): boolean => status !== "added" && asciiLower(path).startsWith(testDirectory);

  const names = files.flatMap(namesOf);
  const blocked = [...new Set(files.flatMap((file) => namesOf(file).filter((path) => definesCheck(path) || changesTest(file.status, path))))].sort();
  if (blocked.length > 0) return { verdict: "blocked", paths: blocked };

  const distinctCount = new Set(files.map(({ filename }) => filename)).size;   // 같은 쪽을 두 번 받아 수만 맞은 목록을 가른다
  if (files.length !== changedFilesCount || distinctCount !== changedFilesCount || files.length >= FILE_LIST_LIMIT || files.length === 0) return { verdict: "unknown", reason: "file_list_incomplete" };
  if (!names.every(isReadablePath)) return { verdict: "unknown", reason: "unreadable_path" };
  if (!files.every(({ status }) => KNOWN_STATUSES.has(status))) return { verdict: "unknown", reason: "unknown_status" };
  if (files.some(({ status, previousFilename }) => STATUSES_WITH_PREVIOUS_NAME.has(status) && !previousFilename)) return { verdict: "unknown", reason: "previous_name_missing" };
  if (baseGithubHasSymlink) return { verdict: "unknown", reason: "github_symlink" };
  return { verdict: "clear" };
}
