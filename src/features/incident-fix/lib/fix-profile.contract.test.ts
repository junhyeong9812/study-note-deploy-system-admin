/** 프로필의 해시 칸 — 검사가 무엇을 도는지 정하는 파일이 사람이 읽은 것과 같은가.
 * - `.github/` 아래(대소문자 무시)의 `tree` 아닌 항목은 githubBlobs 와 정확히 같아야 한다. 하나 더 있어도, 심볼릭 링크가 있어도 거짓이다.
 * - pinnedBlobs 의 경로는 모두 보통 파일의 blob 이고 해시가 같아야 한다. 빈 글은 "아직 읽지 않음"이라 늘 다르다. */
import { describe, expect, it } from "vitest";
import { checkDefinitionVerdict } from "@/features/incident-fix/lib/check-definition-change";
import { pinnedFilesMatch, type FixProfile } from "@/features/incident-fix/lib/fix-profile";
import { LLM_BASE_PATHS, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const DOCKERFILE = "wrapper/Dockerfile";
const RUN_TESTS = "wrapper/run_tests.py";
const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";
const CHECK_WORKFLOW = ".github/workflows/pr-check.yml";
const DOCKERFILE_BLOB = "1".repeat(40);
const RUN_TESTS_BLOB = "2".repeat(40);
const OTHER_BLOB = "f".repeat(40);
/** 두 프로세스로 나누기 전의 Dockerfile — 이 해시로 시작하는 값이 들어가면 켜는 조건을 채우지 않고 문이 열린다 */
const UNSPLIT_DOCKERFILE_PREFIX = "05704a4b";

interface Entry { path: string; mode: string; type: string; sha: string }

const blob = (path: string, sha: string, mode = "100644"): Entry => ({ path, mode, type: "blob", sha });
const folder = (path: string): Entry => ({ path, mode: "040000", type: "tree", sha: "3".repeat(40) });

/** 사람이 두 파일을 읽고 해시를 넣은 뒤의 프로필. */
function pinnedProfile(pinnedBlobs: Record<string, string> = { [DOCKERFILE]: DOCKERFILE_BLOB, [RUN_TESTS]: RUN_TESTS_BLOB }): FixProfile {
  return { ...llmProfile(), pinnedBlobs };
}

/** 프로필과 맞는 트리 — 폴더와 다른 파일도 함께 든다. */
function matchingEntries(): Entry[] {
  const known: Record<string, string> = { ...llmProfile().githubBlobs, [DOCKERFILE]: DOCKERFILE_BLOB };
  return [
    folder(".github"), folder(".github/workflows"), folder("wrapper"),
    ...LLM_BASE_PATHS.map((path) => blob(path, known[path] ?? OTHER_BLOB)),
    blob(RUN_TESTS, RUN_TESTS_BLOB),
  ];
}

const without = (path: string) => matchingEntries().filter((entry) => entry.path !== path);
const changed = (path: string, change: Partial<Entry>) => matchingEntries().map((entry) => (entry.path === path ? { ...entry, ...change } : entry));

describe("llm 의 해시 칸", () => {
  it("두 파일의 칸이 있고 둘 다 사람이 읽은 판(테스트를 두 프로세스로 나눈 뒤)의 해시다", () => {
    expect(llmProfile().pinnedBlobs).toEqual({ [DOCKERFILE]: "80676efdb6e0784ad79544aaff3b08ed5fc58c38", [RUN_TESTS]: "8ccb7b748ce5b370a9ad504c5040e00dd8ffa072" });
    expect(JSON.stringify(llmProfile())).not.toContain(UNSPLIT_DOCKERFILE_PREFIX);
  });

  it("빈 글인 동안에는 어떤 트리와도 맞지 않는다 — 해시가 빈 글인 항목과도", () => {
    const unread = pinnedProfile({ [DOCKERFILE]: "", [RUN_TESTS]: "" });
    expect(pinnedFilesMatch(unread, matchingEntries())).toBe(false);
    const emptyHashes = matchingEntries().map((entry) => ([DOCKERFILE, RUN_TESTS].includes(entry.path) ? { ...entry, sha: "" } : entry));
    expect(pinnedFilesMatch(unread, emptyHashes)).toBe(false);
  });

  it.each([DOCKERFILE, RUN_TESTS])("%s 하나만 빈 글이어도 거짓", (path) => {
    const profile = pinnedProfile({ [DOCKERFILE]: DOCKERFILE_BLOB, [RUN_TESTS]: RUN_TESTS_BLOB, [path]: "" });
    expect(pinnedFilesMatch(profile, matchingEntries())).toBe(false);
    expect(pinnedFilesMatch(profile, changed(path, { sha: "" }))).toBe(false);
  });

  it("run_tests.py 도 검사를 정하는 파일이다 — 그것을 고친 PR 은 blocked", () => {
    expect(llmProfile().checkPaths).toContain(RUN_TESTS);
    expect(checkDefinitionVerdict({
      files: [{ filename: RUN_TESTS, status: "modified" }], changedFilesCount: 1, profile: llmProfile(), baseGithubHasSymlink: false,
    })).toEqual({ verdict: "blocked", paths: [RUN_TESTS] });
  });
});

describe("맞는 트리", () => {
  it("워크플로와 두 파일이 모두 사람이 읽은 것이면 참 — 항목의 차례와 무관하다", () => {
    expect(pinnedFilesMatch(pinnedProfile(), matchingEntries())).toBe(true);
    expect(pinnedFilesMatch(pinnedProfile(), matchingEntries().reverse())).toBe(true);
  });

  it("고정한 파일이 실행 파일(100755)이어도 참", () => {
    expect(pinnedFilesMatch(pinnedProfile(), changed(RUN_TESTS, { mode: "100755" }))).toBe(true);
  });

  it("고정하지 않은 파일이 바뀐 것과 이름이 비슷한 폴더는 보지 않는다", () => {
    expect(pinnedFilesMatch(pinnedProfile(), changed("wrapper/src/app/api.py", { sha: "4".repeat(40) }))).toBe(true);
    expect(pinnedFilesMatch(pinnedProfile(), [...matchingEntries(), blob(".github-notes/a.yml", OTHER_BLOB), blob("docs/.github/a.yml", OTHER_BLOB)])).toBe(true);
  });
});

describe("다르면 거짓", () => {
  it.each([DOCKERFILE, RUN_TESTS, DEPLOY_WORKFLOW, CHECK_WORKFLOW])("%s 의 해시가 다르다 · 한 글자만 다르다 · 앞부분뿐이다 · 파일이 없다", (path) => {
    const sha = matchingEntries().find((entry) => entry.path === path)!.sha;
    const lastCharacterChanged = `${sha.slice(0, -1)}${sha.endsWith("0") ? "1" : "0"}`;
    for (const wrong of [OTHER_BLOB, lastCharacterChanged, sha.slice(0, 12), ""]) {
      expect(pinnedFilesMatch(pinnedProfile(), changed(path, { sha: wrong })), wrong).toBe(false);
    }
    expect(pinnedFilesMatch(pinnedProfile(), without(path))).toBe(false);
  });

  it.each([DOCKERFILE, RUN_TESTS, DEPLOY_WORKFLOW, CHECK_WORKFLOW])("%s 가 심볼릭 링크 · 하위 모듈이면 해시가 같아도 거짓", (path) => {
    expect(pinnedFilesMatch(pinnedProfile(), changed(path, { mode: "120000" }))).toBe(false);
    expect(pinnedFilesMatch(pinnedProfile(), changed(path, { mode: "160000", type: "commit" }))).toBe(false);
  });

  it.each([DOCKERFILE, RUN_TESTS])("%s 가 폴더면 해시가 같아도 거짓", (path) => {
    expect(pinnedFilesMatch(pinnedProfile(), changed(path, { mode: "040000", type: "tree" }))).toBe(false);
  });

  it.each([
    ["워크플로", blob(".github/workflows/extra.yml", OTHER_BLOB)],
    ["워크플로 폴더 밖", blob(".github/dependabot.yml", OTHER_BLOB)],
    ["깊은 폴더", blob(".github/actions/setup/action.yml", OTHER_BLOB)],
    ["대문자 폴더", blob(".GITHUB/workflows/extra.yml", OTHER_BLOB)],
    ["대소문자만 다른 같은 이름", blob(".github/Workflows/deploy.yml", "e51bdff601338cb0a60a55b02fdf52a4d17de03f")],
    ["심볼릭 링크", blob(".github/workflows/link.yml", OTHER_BLOB, "120000")],
    ["하위 모듈", { path: ".github/actions/shared", mode: "160000", type: "commit", sha: OTHER_BLOB }],
  ] as [string, Entry][])(".github/ 아래에 하나 더 있다 — %s", (_label, extra) => {
    expect(pinnedFilesMatch(pinnedProfile(), [...matchingEntries(), extra])).toBe(false);
  });

  it("수는 같지만 하나가 빠지고 다른 하나가 두 번 들었다", () => {
    const deploy = matchingEntries().find((entry) => entry.path === DEPLOY_WORKFLOW)!;
    expect(pinnedFilesMatch(pinnedProfile(), [...without(CHECK_WORKFLOW), deploy])).toBe(false);
  });

  it("두 워크플로의 해시가 서로 바뀌었다", () => {
    const blobs = llmProfile().githubBlobs;
    const swapped = matchingEntries().map((entry) => {
      if (entry.path === DEPLOY_WORKFLOW) return { ...entry, sha: blobs[CHECK_WORKFLOW] };
      return entry.path === CHECK_WORKFLOW ? { ...entry, sha: blobs[DEPLOY_WORKFLOW] } : entry;
    });
    expect(pinnedFilesMatch(pinnedProfile(), swapped)).toBe(false);
  });

  it("고정한 경로와 대소문자만 다른 파일은 그 파일이 아니다", () => {
    expect(pinnedFilesMatch(pinnedProfile(), changed(DOCKERFILE, { path: "wrapper/dockerfile" }))).toBe(false);
  });

  it("빈 트리", () => {
    expect(pinnedFilesMatch(pinnedProfile(), [])).toBe(false);
  });
});

it("받은 항목을 바꾸지 않는다", () => {
  const entries = matchingEntries();
  pinnedFilesMatch(pinnedProfile(), entries);
  expect(entries).toEqual(matchingEntries());
});
