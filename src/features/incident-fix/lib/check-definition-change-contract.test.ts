/** 검사의 정의(워크플로 · 이미지 · 의존성 · 테스트 설정)를 건드린 PR 인가.
 * 계약: 설계(2026-12-24 incident-fix-pr) 부록 가.5. `blocked` 가 `unknown` 보다 앞서고, `unknown` 의 까닭은 형에 적힌 차례로 처음 것이다. */
import { describe, expect, it } from "vitest";
import { checkDefinitionVerdict, type ChangedFile, type CheckDefinitionInput } from "@/features/incident-fix/lib/check-definition-change";
import { llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const modified = (filename: string): ChangedFile => ({ filename, status: "modified" });
const renamed = (previousFilename: string, filename: string): ChangedFile => ({ filename, status: "renamed", previousFilename });
const APP_FILE = modified("wrapper/src/app/api.py");
const NEW_TEST: ChangedFile = { filename: "wrapper/src/test/test_incident_0a1b2c3d4e5f.py", status: "added" };

function verdictOf(files: readonly ChangedFile[], changes: Partial<CheckDefinitionInput> = {}) {
  return checkDefinitionVerdict({ files, changedFilesCount: files.length, profile: llmProfile(), baseGithubHasSymlink: false, ...changes });
}
const unknown = (reason: string) => ({ verdict: "unknown", reason });

describe("clear", () => {
  it("정상 수정 — 앱 파일과 새 테스트", () => {
    expect(verdictOf([APP_FILE, NEW_TEST])).toEqual({ verdict: "clear" });
  });

  it.each([
    ["앞부분만 같은 폴더", ".github-old/ci.yml"], ["점이 없는 폴더", "docs/github/ci.yml"], ["Dockerfile 뒤에 글이 붙음", "wrapper/Dockerfile.bak"],
    ["다른 폴더의 requirements.txt", "docs/requirements.txt"], ["conftest 앞에 글이 붙음", "wrapper/src/app/my_conftest.py"], ["conftest 뒤에 글이 붙음", "wrapper/src/app/conftest.py.md"],
    ["이름이 conftest.py 인 폴더", "wrapper/conftest.py/readme.md"], ["점으로 시작하는 보통 파일", ".gitignore"], ["빈칸과 한글", "docs/설계 문서.md"],
  ])("막는 것의 바로 옆 — %s", (_label, filename) => {
    expect(verdictOf([modified(filename)])).toEqual({ verdict: "clear" });
  });

  it.each(["added", "removed", "modified", "changed", "unchanged"])("아는 상태 %s", (status) => {
    expect(verdictOf([{ filename: "README.md", status }])).toEqual({ verdict: "clear" });
  });

  it.each(["renamed", "copied"])("앞 이름이 있는 %s", (status) => {
    expect(verdictOf([{ filename: "docs/b.md", status, previousFilename: "docs/a.md" }])).toEqual({ verdict: "clear" });
  });

  it("파일 2,999개", () => {
    expect(verdictOf(Array.from({ length: 2999 }, (_unused, index) => modified(`docs/${index}.md`)))).toEqual({ verdict: "clear" });
  });
});

describe("blocked", () => {
  it.each([
    [".github/workflows/pr-check.yml"], [".github/workflows/new.yml"], [".github/CODEOWNERS"], [".github/actions/setup/action.yml"], [".GitHub/Workflows/pr-check.yml"],
    ["wrapper/Dockerfile"], ["wrapper/.dockerignore"], ["wrapper/requirements.txt"], ["wrapper/requirements-dev.txt"], ["wrapper/pyproject.toml"], ["Wrapper/DOCKERFILE"],
    ["conftest.py"], ["wrapper/src/test/conftest.py"], ["wrapper/src/app/usecase/conftest.py"], ["pytest.ini"], ["wrapper/tox.ini"], ["wrapper/setup.cfg"], ["wrapper/PyTest.INI"],
  ])("%s", (filename) => {
    expect(verdictOf([APP_FILE, modified(filename)])).toEqual({ verdict: "blocked", paths: [filename] });
  });

  it.each(["added", "removed", "modified", "changed", "unchanged", "아직 모르는 상태"])("상태가 %s 라도", (status) => {
    expect(verdictOf([{ filename: ".github/workflows/pr-check.yml", status }])).toMatchObject({ verdict: "blocked" });
  });

  it("워크플로를 밖으로 옮김 · 밖에서 옮겨 옴 — 걸린 쪽의 이름만 담는다", () => {
    expect(verdictOf([renamed(".github/workflows/pr-check.yml", "docs/pr-check.yml")])).toEqual({ verdict: "blocked", paths: [".github/workflows/pr-check.yml"] });
    expect(verdictOf([renamed("docs/new.yml", ".github/workflows/new.yml")])).toEqual({ verdict: "blocked", paths: [".github/workflows/new.yml"] });
  });

  it("Dockerfile 과 conftest.py 의 이름을 바꿔 없앰", () => {
    expect(verdictOf([renamed("wrapper/Dockerfile", "wrapper/Dockerfile.old"), renamed("wrapper/src/test/conftest.py", "wrapper/src/test/helpers.py")]))
      .toEqual({ verdict: "blocked", paths: ["wrapper/Dockerfile", "wrapper/src/test/conftest.py", "wrapper/src/test/helpers.py"] });
  });

  it("상태가 이름 바꾸기가 아니어도 앞 이름을 본다", () => {
    expect(verdictOf([{ filename: "docs/a.yml", status: "modified", previousFilename: ".github/workflows/a.yml" }]))
      .toEqual({ verdict: "blocked", paths: [".github/workflows/a.yml"] });
  });

  it("걸린 경로를 겹치지 않게 글자 차례로", () => {
    expect(verdictOf([
      modified("wrapper/pyproject.toml"), renamed(".github/workflows/a.yml", ".github/workflows/b.yml"), APP_FILE, modified("conftest.py"),
      { filename: ".github/workflows/c.yml", status: "copied", previousFilename: ".github/workflows/a.yml" },
    ])).toEqual({ verdict: "blocked", paths: [".github/workflows/a.yml", ".github/workflows/b.yml", ".github/workflows/c.yml", "conftest.py", "wrapper/pyproject.toml"] });
  });

  it("unknown 의 까닭이 모두 함께 있어도 blocked 가 앞선다", () => {
    expect(verdictOf([
      modified(".github/workflows/pr-check.yml"), modified("a//b"), { filename: "a", status: "이상함" }, { filename: "b", status: "renamed" },
    ], { changedFilesCount: 99, baseGithubHasSymlink: true })).toEqual({ verdict: "blocked", paths: [".github/workflows/pr-check.yml"] });
  });
});

describe("unknown", () => {
  it.each([["적음", 3], ["많음", 1], ["0", 0], ["수가 아님", Number.NaN]])("목록의 수가 PR 의 수와 다름 — PR 의 수가 %s", (_label, changedFilesCount) => {
    expect(verdictOf([APP_FILE, NEW_TEST], { changedFilesCount })).toEqual(unknown("file_list_incomplete"));
  });

  it("바뀐 파일이 0", () => {
    expect(verdictOf([])).toEqual(unknown("file_list_incomplete"));
  });

  it("3,000개는 수가 맞아도 다 받았는지 모른다", () => {
    expect(verdictOf(Array.from({ length: 3000 }, (_unused, index) => modified(`docs/${index}.md`)))).toEqual(unknown("file_list_incomplete"));
  });

  const UNREADABLE = [
    ["NUL", "docs/a\u0000.md"], ["역빗금", ".github\\workflows\\a.yml"], ["앞의 빗금", "/docs/a.md"], ["점 조각", "docs/./a.md"],
    ["점점 조각", "docs/../.github/workflows/a.yml"], ["빈 조각", "docs//a.md"], ["끝의 빗금", "docs/"],
  ];
  it.each([["빈 글", ""], ...UNREADABLE])("읽을 수 없는 경로 — %s", (_label, filename) => {
    expect(verdictOf([modified(filename)])).toEqual(unknown("unreadable_path"));
  });
  it.each(UNREADABLE)("읽을 수 없는 앞 이름 — %s", (_label, previousFilename) => {
    expect(verdictOf([renamed(previousFilename, "docs/b.md")])).toEqual(unknown("unreadable_path"));
  });

  it.each(["", "Modified", "deleted", "type_changed", "constructor", "added "])("모르는 상태 %j", (status) => {
    expect(verdictOf([{ filename: "README.md", status }])).toEqual(unknown("unknown_status"));
  });

  it.each(["renamed", "copied"])("%s 인데 앞 이름이 없음", (status) => {
    expect(verdictOf([{ filename: "docs/b.md", status }])).toEqual(unknown("previous_name_missing"));
  });

  it("앞 이름이 빈 글이면 clear 가 아니다", () => {
    expect(verdictOf([renamed("", "docs/b.md")])).toMatchObject({ verdict: "unknown" });
  });

  it("기준의 .github/ 아래에 심볼릭 링크가 있음", () => {
    expect(verdictOf([APP_FILE, NEW_TEST], { baseGithubHasSymlink: true })).toEqual(unknown("github_symlink"));
  });

  it("까닭의 차례 — 하나씩 걷어 내면 다음 것이 나온다(파일의 차례와 무관)", () => {
    const missingPrevious: ChangedFile = { filename: "docs/b.md", status: "renamed" };
    const strangeStatus: ChangedFile = { filename: "docs/a.md", status: "이상함" };
    const unreadablePath = modified("docs//a.md");
    const symlink = { baseGithubHasSymlink: true };
    expect(verdictOf([missingPrevious, strangeStatus, unreadablePath], { ...symlink, changedFilesCount: 9 })).toEqual(unknown("file_list_incomplete"));
    expect(verdictOf([missingPrevious, strangeStatus, unreadablePath], symlink)).toEqual(unknown("unreadable_path"));
    expect(verdictOf([missingPrevious, strangeStatus], symlink)).toEqual(unknown("unknown_status"));
    expect(verdictOf([missingPrevious], symlink)).toEqual(unknown("previous_name_missing"));
  });
});

it("받은 값을 바꾸지 않는다", () => {
  const files = Object.freeze([modified("wrapper/pyproject.toml"), modified(".github/a.yml")].map((file) => Object.freeze(file)));
  expect(verdictOf(files)).toEqual({ verdict: "blocked", paths: [".github/a.yml", "wrapper/pyproject.toml"] });
  expect(files.map((file) => file.filename)).toEqual(["wrapper/pyproject.toml", ".github/a.yml"]);
});
