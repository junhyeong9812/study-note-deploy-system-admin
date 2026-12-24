/** 검사의 정의를 건드린 PR 의 판정 — 승인은 clear 일 때만 열린다. blocked 가 unknown 보다 앞선다. */
import { describe, expect, it } from "vitest";
import { checkDefinitionVerdict, type ChangedFile, type CheckDefinitionInput } from "@/features/incident-fix/lib/check-definition-change";
import { fixProfileFor } from "@/features/incident-fix/lib/fix-profile";

const APP: ChangedFile = { filename: "wrapper/src/app/api.py", status: "modified" };
const verdictOf = (files: ChangedFile[], over: Partial<CheckDefinitionInput> = {}) =>
  checkDefinitionVerdict({ files, changedFilesCount: files.length, profile: fixProfileFor("llm")!, baseGithubHasSymlink: false, ...over });
const unknown = (reason: string) => ({ verdict: "unknown", reason });

it("정상 수정(앱 파일과 새 테스트) → clear", () => {
  expect(verdictOf([APP, { filename: "wrapper/src/test/test_incident_0123456789ab.py", status: "added" }])).toEqual({ verdict: "clear" });
});

describe("blocked", () => {
  it.each([
    ".github/workflows/pr-check.yml", ".github/CODEOWNERS", ".GitHub/actions/x/action.yml", ".github", "wrapper/Dockerfile", "wrapper/dockerfile", "wrapper/Dockerfile.dockerignore", "wrapper/src/.pytest.ini",
    "wrapper/requirements-dev.txt", "wrapper/pyproject.toml", "wrapper/src/test/usecase/conftest.py", "Conftest.py", "setup.cfg",
  ])("%s", (filename) => {
    expect(verdictOf([APP, { filename, status: "modified" }])).toEqual({ verdict: "blocked", paths: [filename] });
  });

  it("옮긴 워크플로 — 나가는 쪽도 들어오는 쪽도. 걸린 이름만 겹치지 않게 글자 차례로", () => {
    const workflow = ".github/workflows/deploy.yml";
    expect(verdictOf([
      { filename: "wrapper/tox.ini", status: "added" },
      { filename: "docs/deploy.yml", status: "renamed", previousFilename: workflow },
      { filename: workflow, status: "renamed", previousFilename: "docs/other.yml" },
    ])).toEqual({ verdict: "blocked", paths: [workflow, "wrapper/tox.ini"] });
  });

  it("이미 있는 테스트를 고침 · 지움 · 옮김 — 더하는 것만 된다", () => {
    const oldTest = "wrapper/src/test/test_api.py";
    for (const status of ["modified", "removed", "changed", "모르는 상태"]) expect(verdictOf([APP, { filename: oldTest, status }])).toEqual({ verdict: "blocked", paths: [oldTest] });
    expect(verdictOf([{ filename: "docs/old.py", status: "renamed", previousFilename: oldTest }])).toEqual({ verdict: "blocked", paths: [oldTest] });
    expect(verdictOf([{ filename: oldTest, status: "renamed", previousFilename: "docs/old.py" }])).toEqual({ verdict: "blocked", paths: [oldTest] });
    expect(verdictOf([{ filename: "Wrapper/src/Test/test_api.py", status: "modified" }]).verdict).toBe("blocked");
    expect(verdictOf([{ filename: oldTest, status: "added" }, { filename: "wrapper/src/test2/a.py", status: "modified" }])).toEqual({ verdict: "clear" });
  });

  it("프로필의 이름 · 경로에 대문자가 있어도 견준다", () => {
    const profile = { checkPaths: ["App/Check.TOML"], checkNames: ["Jest.Config.js"], testDirectory: "App/Tests/" };
    for (const filename of ["app/check.toml", "src/jest.config.js", "app/tests/a.py"]) expect(verdictOf([{ filename, status: "modified" }], { profile })).toEqual({ verdict: "blocked", paths: [filename] });
  });

  it("목록이 모자라도 걸린 것이 있으면 blocked", () => {
    expect(verdictOf([{ filename: "wrapper/Dockerfile", status: "?" }], { changedFilesCount: 9, baseGithubHasSymlink: true }).verdict).toBe("blocked");
  });
});

describe("unknown", () => {
  it("목록의 수가 다름 · 0 · 3,000 이상", () => {
    expect(verdictOf([APP], { changedFilesCount: 2 })).toEqual(unknown("file_list_incomplete"));
    expect(verdictOf([])).toEqual(unknown("file_list_incomplete"));
    expect(verdictOf(Array.from({ length: 3_000 }, () => APP))).toEqual(unknown("file_list_incomplete"));
    expect(verdictOf(Array.from({ length: 2_999 }, (_, index) => ({ filename: `docs/${index}.md`, status: "added" })))).toEqual({ verdict: "clear" });
  });

  it("같은 파일이 두 번 — 수는 맞지만 빠진 파일이 있다", () => {
    expect(verdictOf([APP, APP])).toEqual(unknown("file_list_incomplete"));
    expect(verdictOf([APP, APP], { changedFilesCount: 1 })).toEqual(unknown("file_list_incomplete"));
  });

  it.each(["", "a\0b", "a\\b", "/a", "a//b", "a/", "./.github/x", "a/../.github/x"])("읽지 못하는 경로 %j", (path) => {
    expect(verdictOf([{ filename: path, status: "modified" }])).toEqual(unknown("unreadable_path"));
    if (path !== "") expect(verdictOf([{ filename: "a", status: "renamed", previousFilename: path }])).toEqual(unknown("unreadable_path"));
  });

  it.each([["줄바꿈", "\n"], ["탭", "\t"], ["DEL", "\u007F"], ["방향 뒤집기", "\u202E"], ["폭 없는 빈칸", "\u200B"], ["이형 선택자", "\uFE0F"], ["한글 채움 글자", "\u3164"], ["빈 점자", "\u2800"], ["줄 구분", "\u2028"], ["주석 표지", "\uFFF9"], ["짝 없는 서로게이트", "\uD800"]])(
    "경로에 든 %s — 지금 이름이든 옛 이름이든", (_name, character) => {
      const path = `wrapper/src/app/a${character}.py`;
      expect(verdictOf([APP, { filename: path, status: "added" }])).toEqual(unknown("unreadable_path"));
      expect(verdictOf([{ filename: "docs/a.md", status: "renamed", previousFilename: path }])).toEqual(unknown("unreadable_path"));
    });

  it("모르는 상태 · 옛 이름이 없음 · .github 아래의 링크", () => {
    expect(verdictOf([{ ...APP, status: "Modified" }])).toEqual(unknown("unknown_status"));
    expect(verdictOf([{ ...APP, status: "renamed" }])).toEqual(unknown("previous_name_missing"));
    expect(verdictOf([{ ...APP, status: "copied", previousFilename: "" }])).toEqual(unknown("previous_name_missing"));
    expect(verdictOf([{ ...APP, status: "renamed", previousFilename: "" }])).toEqual(unknown("previous_name_missing"));
    expect(verdictOf([APP], { baseGithubHasSymlink: true })).toEqual(unknown("github_symlink"));
  });

  it("까닭은 형에 적힌 차례 — 파일의 차례가 아니다", () => {
    expect(verdictOf([{ filename: "a", status: "?" }, { filename: "/b", status: "modified" }], { baseGithubHasSymlink: true })).toEqual(unknown("unreadable_path"));
  });
});
