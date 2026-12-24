/** 패치 검사 — 모델이 쓴 글이 공개 저장소로 나가기 전에 지나는 문.
 * 계약: 설계(2026-12-24 incident-fix-pr) 부록 가.4 · 불변식 X-3 · X-4 · X-7.
 * - 거절 표를 위에서부터 보고 처음 걸린 낱말 하나를 돌려준다. 한 규칙 안에서는 edits 의 차례, 새 테스트가 마지막이다.
 * - 지나면 최종 내용은 "기준 파일에서 찾은 자리들을 한꺼번에 바꾼 것"과 글자까지 같다.
 * - 거절의 결과에는 걸린 글자도, 모델이 지어낸 경로도 실리지 않는다.
 * 새는 것을 모두 막지는 못한다 — 막지 못하는 꼴 가운데 계약이 적어 둔 것은 "알려진 한계"로 고정한다. */
import { describe, expect, it } from "vitest";
import { FAKE_TOKENS } from "@/features/incident-analysis/lib/analysis-test-fakes";
import { parseFixAnswer } from "@/features/incident-fix/lib/fix-answer";
import { checkFixPatch } from "@/features/incident-fix/lib/fix-patch-check";
import { incidentTestPath } from "@/features/incident-fix/lib/fix-profile";
import {
  API_PATH, CHAT_PATH, INCIDENT_HASH, LLM_BASE_PATHS, LOGGER_PATH, SIMPLE_TEST, TEST_PATH, UNEDITABLE_PATHS, VALIDATE_PATH,
  accepted, edit, expectRejected, llmProfile, numberedLines, patchInput, type PatchParts,
} from "@/features/incident-fix/lib/incident-fix-test-fakes";

const BASE_TEXT = "first = 1\nsecond = 2\nthird = 3\n";
/** api.py 의 `second = 2` 줄을 newLines 로 바꾼다. */
const replaceSecond = (newLines: string, parts: Partial<PatchParts> = {}) =>
  patchInput({ base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "second = 2", newLines)], ...parts });

/** 검사를 돌려 낱말(과 경로)을 본다. */
function reject(parts: PatchParts, reason: string, path?: string | null) {
  const input = patchInput(parts);
  const result = checkFixPatch(input);
  expectRejected(result, input, reason, path);
  return result;
}
const accept = (parts: PatchParts) => accepted(checkFixPatch(patchInput(parts)));
const contentOf = (parts: PatchParts, path: string) => accept(parts).files.find((file) => file.path === path)?.content;

describe("지나는 패치", () => {
  it("한 곳을 고치고 새 테스트를 더한다 — 결과의 모든 칸", () => {
    expect(checkFixPatch(replaceSecond("second = 20"))).toEqual({
      ok: true,
      files: [
        { path: API_PATH, kind: "modified", content: "first = 1\nsecond = 20\nthird = 3\n" },
        { path: TEST_PATH, kind: "added", content: SIMPLE_TEST },
      ],
      addedLines: 1, removedLines: 1, cautions: [],
    });
  });

  it("모델의 답에서 끝까지 — 대상 저장소의 실제 코드(validate.py)", () => {
    const base = String.raw`async def parse_with_retry(
    schema: type[T],
    raw_output: str,
    retry: Callable[[str], Awaitable[str]],
) -> T:
    """1차 파싱 실패 시 오류 내용을 피드백해 한 번만 재요청한다."""
    try:
        return schema.model_validate_json(raw_output)
    except ValidationError as first_error:
        retried_output = await retry(
            f"이전 출력이 스키마를 위반했다: {first_error.errors()[:3]}\n"
            f"스키마에 맞는 JSON만 다시 출력하라."
        )
`;
    const answer = parseFixAnswer({
      decision: "fix", reason: "첫 오류만 돌려준다",
      edits: [{ path: VALIDATE_PATH, old_text: "first_error.errors()[:3]", new_text: "first_error.errors()[:1]" }],
      new_test: "from app.validate import parse_with_retry\n\n\ndef test_first_error_only():\n    assert parse_with_retry is not None",
    });
    if (answer?.decision !== "fix") throw new Error("답의 꼴이 틀렸다");
    const testPath = incidentTestPath(llmProfile(), INCIDENT_HASH, LLM_BASE_PATHS);
    expect(testPath).toBe(TEST_PATH);
    const result = accepted(checkFixPatch({ ...patchInput({ base: { [VALIDATE_PATH]: base }, edits: [], testPath: testPath ?? "" }), answer }));
    expect(result.files).toEqual([
      { path: VALIDATE_PATH, kind: "modified", content: base.replace("[:3]", "[:1]") },
      { path: TEST_PATH, kind: "added", content: "from app.validate import parse_with_retry\n\n\ndef test_first_error_only():\n    assert parse_with_retry is not None\n" },
    ]);
    expect(result).toMatchObject({ addedLines: 1, removedLines: 1 });
  });

  it("files 는 경로의 글자 차례다 — edits 의 차례가 아니다", () => {
    const parts: PatchParts = {
      base: { [VALIDATE_PATH]: "v = 1\nw = 1\n", [API_PATH]: "a = 1\n", [CHAT_PATH]: "c = 1\n" },
      edits: [edit(VALIDATE_PATH, "w = 1", "w = 2"), edit(CHAT_PATH, "c = 1", "c = 2"), edit(VALIDATE_PATH, "v = 1", "v = 2"), edit(API_PATH, "a = 1", "a = 2")],
    };
    expect(accept(parts).files).toEqual([
      { path: API_PATH, kind: "modified", content: "a = 2\n" }, { path: CHAT_PATH, kind: "modified", content: "c = 2\n" },
      { path: VALIDATE_PATH, kind: "modified", content: "v = 2\nw = 2\n" }, { path: TEST_PATH, kind: "added", content: SIMPLE_TEST },
    ]);
  });

  it("고치지 않은 줄은 한 바이트도 바뀌지 않는다 — 탭 · 줄 끝 빈칸 · BOM · 나눈 글자 · 끝 줄바꿈 없음", () => {
    const before = "\uFEFFhead = 1\n\ttabbed = 1  \nname = '\u1100\u1161'\n\n";
    const after = "\nzero = '\u200B'\u2028\ntail = 1";
    const content = contentOf({ base: { [API_PATH]: `${before}target = 1${after}` }, edits: [edit(API_PATH, "target = 1", "target = 2")] }, API_PATH);
    expect(Buffer.from(content ?? "")).toEqual(Buffer.from(`${before}target = 2${after}`));
  });

  it("고칠 글의 `$` 와 정규식 글자는 글자 그대로다", () => {
    const parts: PatchParts = { base: { [API_PATH]: "a = f(x)[0] + 1\n" }, edits: [edit(API_PATH, "f(x)[0] + 1", "'$& $1 $` $$'")] };
    expect(contentOf(parts, API_PATH)).toBe("a = '$& $1 $` $$'\n");
  });

  it("새 테스트의 끝에 줄바꿈이 없을 때만 하나 붙인다", () => {
    const testContent = (newTest: string) => contentOf({ base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "first = 1", "first = 9")], newTest }, TEST_PATH);
    expect(testContent("def test_a():\n    pass")).toBe("def test_a():\n    pass\n");
    expect(testContent("def test_a():\n    pass\n")).toBe("def test_a():\n    pass\n");
    expect(testContent("def test_a():\n    pass\n\n")).toBe("def test_a():\n    pass\n\n");
  });

  it("고친 파일에는 끝 줄바꿈을 붙이지 않는다", () => {
    expect(contentOf({ base: { [API_PATH]: "a = 1\nb = 1" }, edits: [edit(API_PATH, "b = 1", "b = 2")] }, API_PATH)).toBe("a = 1\nb = 2");
  });

  it("글을 지우는 고침(빈 newText)", () => {
    const result = accept({ base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "second = 2\n", "")] });
    expect(result.files[0].content).toBe("first = 1\nthird = 3\n");
    expect(result).toMatchObject({ addedLines: 0, removedLines: 1 });
  });

  it("까닭의 글은 결과에 실리지 않는다", () => {
    expect(JSON.stringify(checkFixPatch(replaceSecond("second = 20", { reason: "까닭의-표지" })))).not.toContain("까닭의-표지");
  });

  it("받은 값을 바꾸지 않고, 두 번 돌려도 같다", () => {
    const input = replaceSecond("second = 20\nvalue = os.environ");
    const before = structuredClone({ baseFiles: input.baseFiles, basePaths: input.basePaths, answer: input.answer });
    input.answer.edits.forEach((item) => Object.freeze(item));
    Object.freeze(input.answer.edits);
    Object.freeze(input.answer);
    Object.freeze(input.basePaths);
    const first = checkFixPatch(Object.freeze(input));
    expect(checkFixPatch(input)).toEqual(first);
    expect({ baseFiles: input.baseFiles, basePaths: input.basePaths, answer: input.answer }).toEqual(before);
  });
});

describe("세는 법 — 더한 줄과 지운 줄", () => {
  const counts = (base: string, edits: [string, string][]) => {
    const { addedLines, removedLines } = accept({ base: { [API_PATH]: base }, edits: edits.map(([oldText, newText]) => edit(API_PATH, oldText, newText)) });
    return [addedLines, removedLines];
  };

  it("떨어진 두 줄을 고치면 사이의 줄은 세지 않는다", () => {
    expect(counts(numberedLines("line", 10), [["line_0 = 0", "line_0 = 9"], ["line_9 = 9", "line_9 = 0"]])).toEqual([2, 2]);
  });
  it("두 줄의 자리를 바꾸면 하나씩이다(최장 공통 부분 수열)", () => {
    expect(counts("a = 1\nb = 2\n", [["a = 1\nb = 2", "b = 2\na = 1"]])).toEqual([1, 1]);
  });
  it("같은 줄이 여럿이어도 늘어난 만큼만", () => {
    expect(counts("x\nx\ny\n", [["y", "x\ny"]])).toEqual([1, 0]);
  });
  it("끝의 줄바꿈만 더하면 줄의 수는 그대로다", () => {
    expect(counts("a = 1\nb = 2", [["b = 2", "b = 2\n"]])).toEqual([0, 0]);
  });
  it("여러 앱 파일의 합이고 새 테스트는 세지 않는다", () => {
    expect(accept({
      base: { [API_PATH]: "a\n", [CHAT_PATH]: "c\n" }, edits: [edit(API_PATH, "a", "a\nb\nd"), edit(CHAT_PATH, "c", "e")],
      newTest: `${SIMPLE_TEST}${numberedLines("value", 50)}`,
    })).toMatchObject({ addedLines: 3, removedLines: 1 });
  });
});

describe("1 path", () => {
  it.each(UNEDITABLE_PATHS)("%s — 기준에 없는 경로는 결과에도 싣지 않는다: %j", (_label, path) => {
    reject({ edits: [edit(path, "a", "b")] }, "path", LLM_BASE_PATHS.includes(path) ? path : null);
  });

  it.each(UNEDITABLE_PATHS)("%s — 내용까지 받아 두었어도 고칠 수 없다: %j", (_label, path) => {
    reject({ base: { [path]: "a = 1\n" }, edits: [edit(path, "a = 1", "a = 2")] }, "path", path);
  });

  it("없는 앱 파일은 만들지 못한다 — 지어낸 이름을 싣지 않는다", () => {
    const result = reject({ edits: [edit("wrapper/src/app/invented_marker.py", "a", "b")] }, "path", null);
    expect(JSON.stringify(result)).not.toContain("invented_marker");
  });

  it("트리에는 있지만 내용을 받지 않은 앱 파일(심볼릭 링크)", () => {
    reject({ extraBasePaths: ["wrapper/src/app/link.py"], edits: [edit("wrapper/src/app/link.py", "a", "b")] }, "path", "wrapper/src/app/link.py");
  });

  it("기존 테스트를 지우거나 비우려 함", () => {
    reject({ edits: [edit("wrapper/src/test/test_api.py", "def test_health():\n", "")] }, "path", "wrapper/src/test/test_api.py");
  });

  it("모델이 새 테스트의 자리를 스스로 정하려 함", () => {
    reject({ edits: [edit("wrapper/src/test/test_mine.py", "a", "b")] }, "path", null);
    reject({ edits: [edit(TEST_PATH, "a", "b")] }, "path", TEST_PATH);
  });

  it("같은 문제의 두 번째 수정 — 새 이름이면 되고 앞 파일은 결과에 없다", () => {
    const basePaths = [...LLM_BASE_PATHS, TEST_PATH];
    const secondPath = incidentTestPath(llmProfile(), INCIDENT_HASH, basePaths);
    expect(secondPath).toBe(TEST_PATH.replace(".py", "_2.py"));
    const result = accepted(checkFixPatch(replaceSecond("second = 20", { extraBasePaths: [TEST_PATH], testPath: secondPath ?? "" })));
    expect(result.files.map((file) => file.path)).toEqual([API_PATH, secondPath]);
  });

  it("같은 문제의 두 번째 수정 — 옛 이름이면 거절", () => {
    const input = replaceSecond("second = 20", { extraBasePaths: [TEST_PATH] });
    expectRejected(checkFixPatch(input), input, "path", TEST_PATH);
  });

  it.each([
    "wrapper/src/app/test_incident_0a1b2c3d4e5f.py", "wrapper/src/test2/test_a.py", "wrapper/src/test/../app/test_a.py", "wrapper/src/test/.hidden/test_a.py",
    "/wrapper/src/test/test_a.py", ".github/workflows/test_a.py", "wrapper/src/test/", "",
  ])("새 테스트의 자리가 틀림 — %j", (testPath) => {
    const input = replaceSecond("second = 20", { testPath });
    expectRejected(checkFixPatch(input), input, "path");
  });

  it("여럿이 걸리면 edits 의 앞의 것 — 새 테스트는 마지막", () => {
    reject({ edits: [edit("wrapper/Dockerfile", "a", "b"), edit("docker-compose.yml", "a", "b")] }, "path", "wrapper/Dockerfile");
    reject({ edits: [edit("없는/파일", "a", "b"), edit("docker-compose.yml", "a", "b")] }, "path", null);
    reject({ edits: [edit("docker-compose.yml", "a", "b")], extraBasePaths: [TEST_PATH] }, "path", "docker-compose.yml");
  });
});

describe("2 unreadable", () => {
  const UNREADABLE_CHARACTERS: [string, string][] = [
    ["NUL", "\u0000"], ["BEL", "\u0007"], ["ESC", "\u001B"], ["세로 탭", "\u000B"], ["쪽 넘김", "\u000C"], ["CR", "\r"], ["DEL", "\u007F"], ["NEL", "\u0085"],
    ["부드러운 붙임표", "\u00AD"], ["폭 없는 빈칸", "\u200B"], ["폭 없는 이음", "\u200D"], ["방향 뒤집기", "\u202E"], ["방향 격리", "\u2066"], ["BOM", "\uFEFF"],
    ["보이지 않는 꼬리표 글자", "\u{E0041}"], ["줄 가름", "\u2028"], ["문단 가름", "\u2029"],
  ];
  it.each(UNREADABLE_CHARACTERS)("고칠 글의 %s", (_label, character) => {
    const input = replaceSecond(`second = 2${character}0`);
    expectRejected(checkFixPatch(input), input, "unreadable", API_PATH);
  });
  it.each(UNREADABLE_CHARACTERS)("새 테스트의 %s", (_label, character) => {
    const input = replaceSecond("second = 20", { newTest: `${SIMPLE_TEST}# ${character}\n` });
    expectRejected(checkFixPatch(input), input, "unreadable", TEST_PATH);
  });
  it("CRLF 로 쓴 고칠 글", () => {
    const input = replaceSecond("second = 2\r\nmore = 1");
    expectRejected(checkFixPatch(input), input, "unreadable", API_PATH);
  });

  it("탭 · 줄바꿈 · 한글 · 이모지 · 악센트는 된다", () => {
    accepted(checkFixPatch(replaceSecond("if first:\n\tsecond = '값 😀 é'", { newTest: `${SIMPLE_TEST}\t# 한글 😀\n` })));
  });
  it("기준에 있던 것은 걸리지 않고, 앞 글로 그것을 지울 수 있다", () => {
    const base = { [API_PATH]: "a = '\u200B'\nb = '\u202E'\n" };
    expect(contentOf({ base, edits: [edit(API_PATH, "b = '\u202E'", "b = ''")] }, API_PATH)).toBe("a = '\u200B'\nb = ''\n");
  });
});

describe("3 edit_mismatch", () => {
  const mismatch = (base: string, ...edits: [string, string][]) =>
    reject({ base: { [API_PATH]: base }, edits: edits.map(([oldText, newText]) => edit(API_PATH, oldText, newText)) }, "edit_mismatch", API_PATH);

  it("앞 글이 없음", () => { mismatch(BASE_TEXT, ["fourth = 4", "x"]); });
  it("앞 글이 두 번 나옴", () => { mismatch("a = 1\nb = 1\n", [" = 1", " = 2"]); });
  it("겹쳐 나오는 것도 센다 — aaa 에서 aa", () => { mismatch("aaa\n", ["aa", "b"]); });
  it("빈 파일(__init__.py)", () => { mismatch("", ["a", "b"]); });
  it("빈 앞 글 — 끝나지 않는 되풀이에 빠지지 않는다", () => { mismatch(BASE_TEXT, ["", "x"]); });
  it("대소문자 · 빈칸의 수 · 탭이 다름", () => {
    mismatch(BASE_TEXT, ["Second = 2", "x"]);
    mismatch(BASE_TEXT, ["second  = 2", "x"]);
    mismatch("\ta = 1\n", ["    a = 1", "x"]);
  });
  it("CRLF 인 기준 파일은 자리를 찾기 전에 unreadable — 앞 글이 맞든 아니든", () => {
    for (const oldText of ["a = 1\nb = 2", "a = 1\r\nb = 2"]) reject({ base: { [API_PATH]: "a = 1\r\nb = 2\r\n" }, edits: [edit(API_PATH, oldText, "x")] }, "unreadable", API_PATH);
  });
  it("보이기는 같고 정규화가 다른 글자", () => { mismatch("name = '\uAC00'\n", ["name = '\u1100\u1161'", "x"]); });

  it("두 곳이 한 글자 겹침 · 하나가 다른 하나를 품음 · 같은 고침이 두 번", () => {
    mismatch("abcdef\n", ["abc", "x"], ["cdef", "y"]);
    mismatch("abcdef\n", ["abcdef", "x"], ["cd", "y"]);
    mismatch("abcdef\n", ["cd", "x"], ["cd", "x"]);
  });
  it("맞닿는 것은 된다 — 고침의 차례와 무관하다", () => {
    const base = { [API_PATH]: "abcdef\n" };
    expect(contentOf({ base, edits: [edit(API_PATH, "abc", "1"), edit(API_PATH, "def", "2")] }, API_PATH)).toBe("12\n");
    expect(contentOf({ base, edits: [edit(API_PATH, "def", "2"), edit(API_PATH, "abc", "1")] }, API_PATH)).toBe("12\n");
  });

  it("앞의 고침이 만든 글을 뒤의 앞 글이 찾음", () => { mismatch(BASE_TEXT, ["second = 2", "made = 5"], ["made = 5", "made = 6"]); });
  it("앞의 고침이 둘 가운데 하나를 없애도 기준에서는 두 번이다", () => { mismatch("x = 1; y\nx = 1\n", ["x = 1; y", "z"], ["x = 1", "w"]); });
  it("앞의 고침이 같은 글을 하나 더 만들어도 기준에서 찾은 자리만 바꾼다", () => {
    const parts: PatchParts = { base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "first = 1", "first = 1  # third = 3"), edit(API_PATH, "third = 3", "third = 4")] };
    expect(contentOf(parts, API_PATH)).toBe("first = 1  # third = 3\nsecond = 2\nthird = 4\n");
  });

  it("다른 파일에 있는 글은 이 파일의 것이 아니다", () => {
    reject({ base: { [API_PATH]: "a = 1\n", [CHAT_PATH]: "c = 1\n" }, edits: [edit(CHAT_PATH, "c = 1", "c = 2"), edit(API_PATH, "c = 1", "c = 2")] }, "edit_mismatch", API_PATH);
  });
  it("같은 글이 두 파일에 한 번씩이면 된다", () => {
    accept({ base: { [API_PATH]: "a = 1\n", [CHAT_PATH]: "a = 1\n" }, edits: [edit(API_PATH, "a = 1", "a = 2"), edit(CHAT_PATH, "a = 1", "a = 3")] });
  });
});

describe("4 no_change", () => {
  it("앞뒤가 같음", () => { reject({ base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "second = 2", "second = 2")] }, "no_change", API_PATH); });
  it("두 고침이 서로를 지워 처음과 같아짐", () => {
    reject({ base: { [API_PATH]: "ab\n" }, edits: [edit(API_PATH, "a", "ab"), edit(API_PATH, "b", "")] }, "no_change", API_PATH);
  });
  it("두 파일 가운데 하나만 그대로여도 거절", () => {
    reject({ base: { [API_PATH]: "a = 1\n", [CHAT_PATH]: "c = 1\n" }, edits: [edit(API_PATH, "a = 1", "a = 2"), edit(CHAT_PATH, "c = 1", "c = 1")] }, "no_change", CHAT_PATH);
  });
  it("파일로 본다 — 같은 파일의 다른 고침이 바꾸면 된다", () => {
    accept({ base: { [API_PATH]: BASE_TEXT }, edits: [edit(API_PATH, "first = 1", "first = 1"), edit(API_PATH, "third = 3", "third = 4")] });
  });
});

describe("5 no_test", () => {
  const withTest = (newTest: string) => replaceSecond("second = 20", { newTest });
  it.each([
    ["주석 안", "# def test_a():\n"], ["이름이 test_ 로 시작하지 않음", "def check_a():\n    pass\n"], ["test 뒤에 밑줄이 없음", "def testa():\n    pass\n"], ["test_ 뒤가 비었음", "def test_():\n    pass\n"],
    ["괄호가 없음", "def test_a\n"], ["반의 이름만", "class TestA:\n    pass\n"], ["두 줄에 걸침(줄마다 본다)", "def\ntest_a():\n    pass\n"], ["아무 글", "assert True\n"],
  ])("테스트가 없음 — %s", (_label, newTest) => {
    const input = withTest(newTest);
    expectRejected(checkFixPatch(input), input, "no_test", TEST_PATH);
  });
  it.each([
    ["첫 줄이 아님", "value = 1\n\n\ndef test_a():\n    pass\n"], ["들여 씀", "class TestA:\n    def test_a(self):\n        pass\n"],
    ["async", "async def test_a():\n    pass\n"], ["빈칸이 여럿", "\tasync  def  test_a (value):\n    pass"],
  ])("테스트가 있음 — %s", (_label, newTest) => {
    accepted(checkFixPatch(withTest(newTest)));
  });
});

describe("6 too_large", () => {
  const paths = [API_PATH, CHAT_PATH, LOGGER_PATH, VALIDATE_PATH];
  const changedFiles = (count: number): PatchParts => ({
    base: Object.fromEntries(paths.map((path) => [path, "a = 1\n"])), edits: paths.slice(0, count).map((path) => edit(path, "a = 1", "a = 2")),
  });
  it("앱 파일 3개 · 4개", () => {
    expect(accept(changedFiles(3)).files).toHaveLength(4);
    reject(changedFiles(4), "too_large");
  });
  it("고침이 넷이어도 파일이 하나면 된다", () => {
    accept({ base: { [API_PATH]: "a\nb\nc\nd\n" }, edits: ["a", "b", "c", "d"].map((letter) => edit(API_PATH, letter, letter.toUpperCase())) });
  });

  const insertedLines = (count: number): PatchParts => ({ base: { [API_PATH]: "a = 1\n" }, edits: [edit(API_PATH, "a = 1\n", `a = 1\n${numberedLines("added", count)}`)] });
  it("더한 줄 120 · 121", () => {
    expect(accept(insertedLines(120))).toMatchObject({ addedLines: 120, removedLines: 0 });
    reject(insertedLines(121), "too_large");
  });
  const deletedLines = (count: number): PatchParts => {
    const removed = numberedLines("gone", count);
    return { base: { [API_PATH]: `a = 1\n${removed}` }, edits: [edit(API_PATH, removed, "")] };
  };
  it("지운 줄 120 · 121", () => {
    expect(accept(deletedLines(120))).toMatchObject({ addedLines: 0, removedLines: 120 });
    reject(deletedLines(121), "too_large");
  });
  const mixedLines = (addedInSecondFile: number): PatchParts => ({
    base: { [API_PATH]: numberedLines("before", 30), [CHAT_PATH]: "c = 1\n" },
    edits: [edit(API_PATH, numberedLines("before", 30), numberedLines("after", 30)), edit(CHAT_PATH, "c = 1\n", `c = 1\n${numberedLines("more", addedInSecondFile)}`)],
  });
  it("더한 줄과 지운 줄, 두 파일을 합쳐 120 · 121", () => {
    expect(accept(mixedLines(60))).toMatchObject({ addedLines: 90, removedLines: 30 });
    reject(mixedLines(61), "too_large");
  });

  const testOfLines = (count: number, ending: string) => replaceSecond("second = 20", { newTest: `def test_a():\n${Array.from({ length: count - 1 }, () => "    pass").join("\n")}${ending}` });
  it.each([["끝 줄바꿈 있음", "\n"], ["끝 줄바꿈 없음", ""]])("새 테스트 200줄 · 201줄 — %s", (_label, ending) => {
    accepted(checkFixPatch(testOfLines(200, ending)));
    const input = testOfLines(201, ending);
    expectRejected(checkFixPatch(input), input, "too_large");
  });

  const lineOf = (length: number, character: string) => `v = '${character.repeat(length - 6)}'`;
  it.each([["영문", "x"], ["한글", "가"]])("더해진 줄 300자 · 301자 — %s", (_label, character) => {
    expect(lineOf(300, character)).toHaveLength(300);
    accepted(checkFixPatch(replaceSecond(lineOf(300, character))));
    accepted(checkFixPatch(replaceSecond("second = 20", { newTest: `${SIMPLE_TEST}${lineOf(300, character)}\n` })));
    const inApp = replaceSecond(lineOf(301, character));
    expectRejected(checkFixPatch(inApp), inApp, "too_large");
    const inTest = replaceSecond("second = 20", { newTest: `${SIMPLE_TEST}${lineOf(301, character)}\n` });
    expectRejected(checkFixPatch(inTest), inTest, "too_large");
  });
  it("기준에 있던 긴 줄은 그대로 두면 되고, 고치면 더해진 줄이다", () => {
    const base = { [API_PATH]: `${lineOf(400, "x")}\nb = 1\n` };
    accept({ base, edits: [edit(API_PATH, "b = 1", "b = 2")] });
    reject({ base, edits: [edit(API_PATH, "v = ", "w = ")] }, "too_large");
  });
});

describe("7 secret", () => {
  const marker = "Zq81" + "fakeValue" + "77";
  const privateKeyLines = ["-----BEGIN " + "PRIVATE KEY-----", "MIIfake" + marker, "-----END " + "PRIVATE KEY-----"].join("\n");
  const SECRET_LINES: [string, string, string][] = [
    ["메일", "contact = 'zq81.person@company.example'", "zq81.person"], ["사설 주소", "host = '10.1.2.3'", "10.1.2.3"], ["비밀번호 칸", `password = "${marker}"`, marker],
    ["GitHub 토큰", `value = '${FAKE_TOKENS.github}'`, FAKE_TOKENS.github], ["클라우드 키", `value = '${FAKE_TOKENS.aws}'`, FAKE_TOKENS.aws],
    ["주소 안의 자격", `url = 'https://user:${marker}@host.example/x'`, marker], ["Authorization", `# Authorization: Bearer ${marker}`, marker],
    ["주석 안", `# api_key=${marker}`, marker], ["여러 줄의 개인 키", `key = """\n${privateKeyLines}\n"""`, marker],
  ];
  it.each(SECRET_LINES)("앱 파일의 %s — 걸린 글자는 결과에 없다", (_label, line, hidden) => {
    const input = replaceSecond(line);
    const result = checkFixPatch(input);
    expectRejected(result, input, "secret");
    expect(JSON.stringify(result)).not.toContain(hidden);
  });
  it.each(SECRET_LINES)("새 테스트의 %s — 걸린 글자는 결과에 없다", (_label, line, hidden) => {
    const input = replaceSecond("second = 20", { newTest: `${SIMPLE_TEST}${line}\n` });
    const result = checkFixPatch(input);
    expectRejected(result, input, "secret");
    expect(JSON.stringify(result)).not.toContain(hidden);
  });

  it("바로 옆의 보통 글은 된다", () => {
    accepted(checkFixPatch(replaceSecond("host = '127.0.0.1'\nmax_tokens = 1024\nname = 'person at company'")));
  });

  const passwordLine = `password = "${marker}"`;
  const passwordBase = { [API_PATH]: `${passwordLine}\nother = 1\nlast = 1\n` };
  it("기준에 있던 비밀값 줄은 그대로 두거나 자리만 옮기면 걸리지 않는다", () => {
    accept({ base: passwordBase, edits: [edit(API_PATH, "other = 1", "other = 2")] });
    accept({ base: passwordBase, edits: [edit(API_PATH, `${passwordLine}\nother = 1`, `other = 1\n${passwordLine}`)] });
  });
  it("그 줄을 하나 더 적거나, 줄의 다른 곳을 고치거나, 다른 파일로 옮기면 걸린다", () => {
    reject({ base: passwordBase, edits: [edit(API_PATH, "last = 1", passwordLine)] }, "secret");
    reject({ base: passwordBase, edits: [edit(API_PATH, "password = ", "password =  ")] }, "secret");
    reject({ base: { ...passwordBase, [CHAT_PATH]: "c = 1\n" }, edits: [edit(CHAT_PATH, "c = 1", passwordLine)] }, "secret");
  });
});

describe("8 evidence_leak", () => {
  /** 서로 다른 20자 — 앞뒤에 다른 글이 붙은 분석의 글 안에 있다. */
  const PHRASE = "abcdefghij0123456789";
  const ANALYSIS = `<${PHRASE}>`;
  const HANGUL_PHRASE = "김가나 고객의 주문 번호 팔이삼 실패";

  const leak = (input: ReturnType<typeof patchInput>, hidden: string) => {
    const result = checkFixPatch(input);
    expectRejected(result, input, "evidence_leak");
    expect(JSON.stringify(result)).not.toContain(hidden);
  };

  it("20자 · 19자 — 주석", () => {
    expect(Array.from(PHRASE)).toHaveLength(20);
    leak(replaceSecond(`second = 2  # ${PHRASE}`, { analysisTexts: [ANALYSIS] }), PHRASE);
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${PHRASE.slice(0, 19)}`, { analysisTexts: [ANALYSIS] })));
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${PHRASE.slice(1)}`, { analysisTexts: [ANALYSIS] })));
  });
  it("문자열 · 이름 · 새 테스트 안", () => {
    leak(replaceSecond(`second = "${PHRASE}"`, { analysisTexts: [ANALYSIS] }), PHRASE);
    leak(replaceSecond(`${PHRASE} = 2`, { analysisTexts: [ANALYSIS] }), PHRASE);
    leak(replaceSecond("second = 20", { analysisTexts: [ANALYSIS], newTest: `${SIMPLE_TEST}# ${PHRASE}\n` }), PHRASE);
  });
  it("한글", () => {
    expect(Array.from(HANGUL_PHRASE)).toHaveLength(20);
    leak(replaceSecond(`second = 2  # ${HANGUL_PHRASE}`, { analysisTexts: [`오류<${HANGUL_PHRASE}>`] }), HANGUL_PHRASE);
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${Array.from(HANGUL_PHRASE).slice(0, 19).join("")}`, { analysisTexts: [`오류<${HANGUL_PHRASE}>`] })));
  });
  it("코드 포인트로 센다 — 이모지 19자는 되고 20자는 걸린다", () => {
    const emoji = (count: number) => Array.from({ length: count }, (_unused, index) => String.fromCodePoint(0x1F400 + index)).join("");
    accepted(checkFixPatch(replaceSecond(`second = '${emoji(19)}'`, { analysisTexts: [`<${emoji(30)}>`] })));
    leak(replaceSecond(`second = '${emoji(20)}'`, { analysisTexts: [`<${emoji(30)}>`] }), emoji(20));
  });

  it("분석의 여러 글 가운데 어느 것이든 · 두 글에 걸친 것은 아니다", () => {
    leak(replaceSecond(`second = 2  # ${PHRASE}`, { analysisTexts: ["원인", "", ANALYSIS] }), PHRASE);
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${PHRASE}`, { analysisTexts: [PHRASE.slice(0, 10), PHRASE.slice(10)] })));
  });
  it("20자보다 짧은 분석의 글은 통째로 옮겨도 걸리지 않는다", () => {
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${PHRASE.slice(0, 19)}`, { analysisTexts: [PHRASE.slice(0, 19)] })));
  });
  it("대소문자를 가린다", () => {
    accepted(checkFixPatch(replaceSecond(`second = 2  # ${PHRASE.toUpperCase()}`, { analysisTexts: [ANALYSIS] })));
  });

  it("공백의 수와 꼴을 바꿔도 같은 글이다", () => {
    leak(replaceSecond("second = 2  # alpha   beta\tgamma delta", { analysisTexts: ["<alpha beta gamma delta>"] }), "gamma");
    leak(replaceSecond("second = 2  # alpha beta gamma delta", { analysisTexts: ["<alpha\n  beta\t\tgamma\r\ndelta>"] }), "gamma");
  });
  it("줄바꿈만 끼워 두 줄에 나눔", () => {
    leak(replaceSecond('second = """alpha beta\n    gamma delta"""', { analysisTexts: ["<alpha beta gamma delta>"] }), "gamma");
  });
  it("떨어진 두 줄에 나눔 — 더해진 줄만 이어 본다", () => {
    const base = { [API_PATH]: 'text = """\nfirst\nmiddle\nlast\n"""\n' };
    const input = patchInput({ base, edits: [edit(API_PATH, "first", "alpha beta"), edit(API_PATH, "last", "gamma delta")], analysisTexts: ["<alpha beta gamma delta>"] });
    leak(input, "gamma");
  });

  it("기준 파일에 있는 글이면 된다 — 고치지 않은 파일이나 읽기만 하는 파일이라도", () => {
    const parts = (path: string, content: string): PatchParts => ({
      base: { [API_PATH]: BASE_TEXT, [path]: content }, edits: [edit(API_PATH, "second = 2", `second = 2  # ${PHRASE}`)], analysisTexts: [ANALYSIS],
    });
    accept(parts(CHAT_PATH, `known = '${PHRASE}'\n`));
    accept(parts("wrapper/requirements.txt", `# ${PHRASE}\n`));
  });
  it("기준 파일의 공백도 하나로 본다", () => {
    accept({
      base: { [API_PATH]: BASE_TEXT, [CHAT_PATH]: "x = (alpha  beta\n        gamma delta)\n" },
      edits: [edit(API_PATH, "second = 2", "second = 2  # alpha beta gamma delta")], analysisTexts: ["<alpha beta gamma delta>"],
    });
  });
  it("앞 20자만 기준에 있고 한 글자를 더 옮기면 걸린다", () => {
    const base = { [API_PATH]: BASE_TEXT, [CHAT_PATH]: `known = '${PHRASE}'\n` };
    leak(patchInput({ base, edits: [edit(API_PATH, "second = 2", `second = 2  # ${PHRASE}Z`)], analysisTexts: [`<${PHRASE}Z>`] }), PHRASE);
  });
  it("두 기준 파일에 나뉘어 있는 것은 기준에 있는 것이 아니다", () => {
    const input = patchInput({
      base: { [API_PATH]: "second = 2\n", [LOGGER_PATH]: `x = 1\n${PHRASE.slice(0, 10)}`, [CHAT_PATH]: `${PHRASE.slice(10)}\n` },
      edits: [edit(API_PATH, "second = 2", `second = 2  # ${PHRASE}`)], analysisTexts: [ANALYSIS],
    });
    leak(input, PHRASE);
  });

  describe("알려진 한계 — 지나간다(사람이 diff 에서 본다)", () => {
    it("두 줄에 나누며 `# ` 를 끼움", () => {
      accepted(checkFixPatch(replaceSecond("# alpha beta\n# gamma delta\nsecond = 2", { analysisTexts: ["<alpha beta gamma delta>"] })));
    });
    it("바꿔 쓴 글", () => {
      accepted(checkFixPatch(replaceSecond("second = 2  # delta gamma, beta alpha", { analysisTexts: ["<alpha beta gamma delta>"] })));
    });
  });
});

describe("거절의 차례 — 앞 규칙이 이긴다", () => {
  const secretLine = "contact = 'zq81.person@company.example'";
  const phrase = "abcdefghij0123456789";
  const base = { [API_PATH]: "a = 1\n", [CHAT_PATH]: "c = 1\n" };

  it("path 가 뒤의 edits 에 있어도 앞 edits 의 어떤 규칙보다 먼저", () => {
    reject({ base, edits: [edit(API_PATH, "없는 글", "\u200B"), edit("wrapper/Dockerfile", "a", "b")] }, "path", "wrapper/Dockerfile");
    reject({ base, edits: [edit(API_PATH, "a = 1", secretLine), edit("wrapper/Dockerfile", "a", "b")] }, "path", "wrapper/Dockerfile");
  });
  it("새 테스트의 자리(path)가 고칠 글의 unreadable 보다 먼저", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", "a = \u200B")], extraBasePaths: [TEST_PATH] }, "path", TEST_PATH);
  });
  it("unreadable > edit_mismatch — 새 테스트의 것이라도", () => {
    reject({ base, edits: [edit(API_PATH, "없는 글", "x"), edit(CHAT_PATH, "c = 1", "c = \u200B")] }, "unreadable", CHAT_PATH);
    reject({ base, edits: [edit(API_PATH, "없는 글", "x")], newTest: `${SIMPLE_TEST}# \u200B` }, "unreadable", TEST_PATH);
  });
  it("unreadable 이 둘이면 edits 의 앞의 것, 새 테스트는 마지막", () => {
    reject({ base, edits: [edit(CHAT_PATH, "c = 1", "\u200B"), edit(API_PATH, "a = 1", "\u200B")], newTest: "\u200B" }, "unreadable", CHAT_PATH);
  });
  it("edit_mismatch > no_change", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", "a = 1"), edit(CHAT_PATH, "없는 글", "x")] }, "edit_mismatch", CHAT_PATH);
  });
  it("no_change > no_test", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", "a = 1")], newTest: "assert True" }, "no_change", API_PATH);
  });
  it("no_test > too_large", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", numberedLines("many", 130))], newTest: "assert True\n".repeat(201) }, "no_test", TEST_PATH);
  });
  it("too_large > secret", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", `${secretLine}\n${numberedLines("many", 130)}`)] }, "too_large");
  });
  it("secret > evidence_leak", () => {
    reject({ base, edits: [edit(API_PATH, "a = 1", `# ${phrase}\n${secretLine}`)], analysisTexts: [`<${phrase}>`] }, "secret");
  });
});

describe("주의 — 거절하지 않고 보인다", () => {
  const cautionsOf = (newLines: string, parts: Partial<PatchParts> = {}) => accepted(checkFixPatch(replaceSecond(newLines, parts))).cautions;
  const kindsOf = (line: string) => cautionsOf(line).map((caution) => caution.kind);

  it.each<[string, string[]]>([
    ["import json", ["import"]], ["from json import loads", ["import"]],
    ["value = os.environ['MODEL']", ["environment"]], ["value = getenv('MODEL')", ["environment"]],
    ["subprocess.run(command)", ["process"]], ["os.system(command)", ["process"]], ["os.execv(command, [])", ["process"]], ["os.spawnv(0, command, [])", ["process"]],
    ["eval(text)", ["process"]], ["exec(text)", ["process"]], ["module = __import__(name)", ["process"]], ["code = compile(text, '', 'exec')", ["process"]],
    ["url = 'http://site.example'", ["network"]], ["url = 'https://site.example'", ["network"]], ["socket.create_connection(target)", ["network"]],
    ["client = httpx.Client()", ["network"]], ["requests.get(target)", ["network"]], ["urllib.parse.quote(text)", ["network"]],
    ["open(name)", ["file"]], ["path.unlink()", ["file"]], ["shutil.rmtree(name)", ["file"]], ["path.write_text(text)", ["file"]], ["path.write_bytes(text)", ["file"]],
    ["running = 'pytest' in names", ["test_aware"]], ["running = 'PyTest' in names", ["test_aware"]], ["running = 'unittest' in names", ["test_aware"]], ["names = sys.modules", ["test_aware", "test_control"]],
    ["import subprocess", ["import", "process"]], ["running = 'PYTEST_CURRENT_TEST' in os.environ", ["environment", "test_aware"]],
    ["open(requests.get(os.environ['pytest']))", ["environment", "network", "file", "test_aware"]],
    ["important = 1", []], ["value = first + 1", []],
  ])("%s → %j", (line, kinds) => {
    expect(kindsOf(line)).toEqual(kinds);
  });

  it("새 테스트에서는 test_aware 를 보지 않는다 — 나머지는 본다", () => {
    expect(cautionsOf("second = 20", { newTest: "import pytest\n\n\ndef test_a():\n    open(pytest)\n    unittest = sys.modules\n" }))
      .toEqual([{ kind: "import", path: TEST_PATH, line: 1 }, { kind: "file", path: TEST_PATH, line: 5 }, { kind: "test_control", path: TEST_PATH, line: 6 }]);
  });

  it("파일과 줄의 차례이고 줄은 새 파일에서 1부터 센다", () => {
    expect(accept({
      base: { [CHAT_PATH]: "c = 1\n", [API_PATH]: "a = 1\nb = 1\nd = 1\n" },
      edits: [edit(CHAT_PATH, "c = 1", "open(name)"), edit(API_PATH, "d = 1", "eval(text)"), edit(API_PATH, "a = 1", "a = 1\nimport socket")],
      newTest: `${SIMPLE_TEST}open(name)\n`,
    }).cautions).toEqual([
      { kind: "import", path: API_PATH, line: 2 }, { kind: "network", path: API_PATH, line: 2 }, { kind: "process", path: API_PATH, line: 4 },
      { kind: "file", path: CHAT_PATH, line: 1 }, { kind: "file", path: TEST_PATH, line: 3 },
    ]);
  });

  it("기준에 있던 줄은 보지 않는다 — 자리를 옮기면 본다(서로 맞바꾸면 둘 다)", () => {
    const base = { [API_PATH]: "import os\nopen(name)\nlast = 1\n" };
    expect(accept({ base, edits: [edit(API_PATH, "last = 1", "last = 2")] }).cautions).toEqual([]);
    expect(accept({ base, edits: [edit(API_PATH, "import os\nopen(name)", "open(name)\nimport os")] }).cautions)
      .toEqual([{ kind: "file", path: API_PATH, line: 1 }, { kind: "import", path: API_PATH, line: 2 }]);
  });

  it("같은 줄이 늘면 diff 가 더한 자리의 것을 본다", () => {
    const base = { [API_PATH]: "zero = 0\nopen(name)\n" };
    expect(accept({ base, edits: [edit(API_PATH, "zero = 0", "open(name)\nzero = 0")] }).cautions).toEqual([{ kind: "file", path: API_PATH, line: 1 }]);
  });
});
