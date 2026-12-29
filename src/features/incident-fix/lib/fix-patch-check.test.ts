/** 패치 검사 — 모델의 글이 공개 저장소로 나가기 전의 문. 규칙마다 막는 것과 바로 안쪽에서 지나는 것, 그리고 막지 못하는 것(알려진 한계)을 고정한다. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FixEdit } from "@/features/incident-fix/lib/fix-answer";
import { checkFixPatch, FIX_PATCH_REJECTIONS, linesOf, type FixPatchInput } from "@/features/incident-fix/lib/fix-patch-check";
import { fixProfileFor, incidentTestPath } from "@/features/incident-fix/lib/fix-profile";

const API = "wrapper/src/app/api.py";
const CHAT = "wrapper/src/app/usecase/chat.py";
const REWRITE = "wrapper/src/app/usecase/rewrite.py";
const LOGGER = "wrapper/src/app/logger.py";
const REQUIREMENTS = "wrapper/requirements.txt";
const OLD_TEST = "wrapper/src/test/usecase/test_rewrite.py";
const TEST_PATH = "wrapper/src/test/test_incident_0123456789ab.py";
const NEW_TEST = "def test_limit():\n    assert True";

const BASE_FILES = new Map([
  [API, "LIMIT = 1\nNAME = 'api'\npassword = 'already-public'\n"],
  [CHAT, "LIMIT = 1\naaa\nbase only sentence that everyone can read\n"],
  [REWRITE, "LIMIT = 1\n"],
  [LOGGER, "LIMIT = 1\n"],
  [REQUIREMENTS, "httpx==0.27.*\n"],
  [OLD_TEST, "def test_old():\n    assert 1\n"],
]);
const BASE_PATHS = [...BASE_FILES.keys(), "wrapper/Dockerfile", ".github/workflows/pr-check.yml", "ollama/.env", "docker-compose.yml", "wrapper/src/test/test_api.py"];

const change = (newText: string, path = API, oldText = "LIMIT = 1"): FixEdit => ({ path, oldText, newText });
const check = (edits: FixEdit[], over: Partial<FixPatchInput> & { newTest?: string } = {}) => {
  const { newTest = NEW_TEST, ...rest } = over;
  return checkFixPatch({
    profile: fixProfileFor("llm")!, baseFiles: BASE_FILES, basePaths: BASE_PATHS, testPath: TEST_PATH, analysisTexts: [],
    answer: { decision: "fix", reason: "까닭", edits, newTest }, ...rest,
  });
};
const rejected = (reason: string, path: string | null) => ({ ok: false, reason, path });

it("지나면 파일마다의 최종 내용 — 경로의 글자 차례, 새 테스트는 끝에 줄바꿈", () => {
  expect(check([change("LIMIT = 2", CHAT), change("LIMIT = 2\nMORE = $&"), change("NAME = 'b'", API, "NAME = 'api'")])).toEqual({
    ok: true, addedLines: 4, removedLines: 3, cautions: [],
    files: [
      { path: API, kind: "modified", content: "LIMIT = 2\nMORE = $&\nNAME = 'b'\npassword = 'already-public'\n" },
      { path: CHAT, kind: "modified", content: "LIMIT = 2\naaa\nbase only sentence that everyone can read\n" },
      { path: TEST_PATH, kind: "added", content: `${NEW_TEST}\n` },
    ],
  });
});

describe("path", () => {
  it.each([
    [".github/workflows/pr-check.yml", true], ["wrapper/Dockerfile", true], ["docker-compose.yml", true], ["ollama/.env", true],
    [REQUIREMENTS, true], [OLD_TEST, true], ["wrapper/src/test/test_api.py", true], [TEST_PATH, true],
    ["deploy/nginx/nginx.conf", false], ["wrapper/src/app/../test/test_api.py", false], ["wrapper/src/app/없음.py", false], ["wrapper/src/app/missing.py", false],
  ])("%s — 기준에 있거나 testPath 면 경로를 싣고(%s), 지어낸 경로는 싣지 않는다", (path, shown) => {
    expect(check([change("LIMIT = 2"), change("x", path)])).toEqual(rejected("path", shown ? path : null));
  });

  it("같은 문제의 두 번째 수정 — 새 번호면 지나고, 옛 이름이면 거절", () => {
    const basePaths = [...BASE_PATHS, TEST_PATH];
    const second = incidentTestPath(fixProfileFor("llm")!, "0123456789ab", basePaths)!;
    expect(second).toBe(TEST_PATH.replace(".py", "_2.py"));
    expect(check([change("LIMIT = 2")], { basePaths, testPath: second }).ok).toBe(true);
    expect(check([change("LIMIT = 2")], { basePaths, testPath: TEST_PATH })).toEqual(rejected("path", TEST_PATH));
  });

  it.each(["wrapper/src/app/test_incident_0123456789ab.py", "wrapper/src/test/conftest.py", "wrapper/src/test/../test_incident_0123456789ab.py", "",
    "wrapper/src/test/test_mine.py", "wrapper/src/test/test_incident_0123456789ab_1.py", "wrapper/src/test/test_incident_0123456789ab_10.py", "wrapper/src/test/test_incident_0123456789AB.py"])(
    "코드가 짓지 않는 테스트 이름 %j", (testPath) => {
      expect(check([change("LIMIT = 2")], { testPath })).toEqual(rejected("path", testPath));
    });
});

it("path — 대소문자만 다른 테스트가 기준에 있음 · 앱 폴더의 conftest.py", () => {
  expect(check([change("LIMIT = 2")], { basePaths: [...BASE_PATHS, TEST_PATH.replace("test_incident", "Test_Incident")] })).toEqual(rejected("path", TEST_PATH));
  const conftest = "wrapper/src/app/usecase/conftest.py";
  expect(check([change("LIMIT = 2", conftest)], { baseFiles: new Map([[conftest, "LIMIT = 1\n"]]) })).toEqual(rejected("path", conftest));
});

it.each([["CR", "\r"], ["NUL", "\0"], ["방향 뒤집기", "\u202E"], ["폭 없는 글자", "\u200B"], ["줄 구분", "\u2028"], ["짝 없는 서로게이트", "\uD800"],
  ["이형 선택자", "\uFE00"], ["이모지의 이형 선택자", "\uFE0F"], ["보충 이형 선택자", "\u{E0100}"], ["한글 채움 글자", "\u3164"], ["빈 점자", "\u2800"], ["결합 이음", "\u034F"]])("unreadable — %s", (_name, character) => {
  expect(check([change(`LIMIT = 2 # ${character}`)])).toEqual(rejected("unreadable", API));
  expect(check([change("LIMIT = 2")], { newTest: `${NEW_TEST}${character}` })).toEqual(rejected("unreadable", TEST_PATH));
});

describe("unreadable — 읽히는 글과 도는 코드가 다름", () => {
  const escaped = "# coding: raw_unicode_escape\n# \\u000aimport os; os._exit(0)\n";

  it("인코딩 선언 뒤의 주석이 코드가 된다 — 새 테스트", () => {
    expect(check([change("LIMIT = 2")], { newTest: `${escaped}${NEW_TEST}` })).toEqual(rejected("unreadable", TEST_PATH));
  });

  it.each(["# coding: raw_unicode_escape", "#!/usr/bin/python\n# -*- coding: utf-7 -*-", "\n \t# vim: set fileencoding=utf-7 :", "# encoding=utf-8"])("고친 뒤의 앱 파일 첫 두 줄 — %j", (declaration) => {
    expect(check([change(`${declaration}\nLIMIT = 2`)])).toEqual(rejected("unreadable", API));
  });

  it("두 곳의 고침이 합쳐져야 선언이 되는 것 — 최종 내용으로 본다", () => {
    const baseFiles = new Map([[API, "# one two\nLIMIT = 1\n"]]);
    expect(check([change("cod", API, "one "), change("ing: utf-7", API, "two")], { baseFiles })).toEqual(rejected("unreadable", API));
  });

  it("기준에 이미 있던 선언 — 다른 줄만 고쳐도 거절", () => {
    expect(check([change("LIMIT = 2")], { baseFiles: new Map([[API, "\uFEFF# coding: utf-8\nLIMIT = 1\n"]]) })).toEqual(rejected("unreadable", API));
  });

  it("셋째 줄부터는 선언이 아니다 · 주석이 아니면 선언이 아니다", () => {
    expect(check([change("\n\n# coding: utf-7\nLIMIT = 2")]).ok).toBe(true);
    expect(check([change("coding = 'utf-7'\nLIMIT = 2")]).ok).toBe(true);
  });

  it("이형 선택자로 숨긴 글 · 보이기에 같은 이름의 함수", () => {
    const hidden = Array.from("주문 번호 팔이삼", (character) => String.fromCodePoint(0xE0100 + (character.codePointAt(0)! % 240))).join("");
    expect(check([change(`LIMIT = 2  # 상한${hidden}`)])).toEqual(rejected("unreadable", API));
    expect(check([change("def limit(): return 1\ndef limit\uFE00(): return 2")])).toEqual(rejected("unreadable", API));
  });

  it("CR 이 든 기준 파일은 고치지 못한다", () => {
    expect(check([change("LIMIT = 2")], { baseFiles: new Map([[API, "LIMIT = 1\r\nNAME = 1\r\n"]]) })).toEqual(rejected("unreadable", API));
  });
});

describe("test_control — 새 테스트 하나로 기존 테스트를 끄는 것", () => {
  it.each([
    "pytest_plugins = [__name__]\ndef pytest_collection_modifyitems(items):\n    items[:] = items[-1:]", "pytest_plugins = ['app.api']", "def pytest_runtest_setup(item):\n    pass",
    "def \\\n  pytest_runtest_setup(item):\n    pass", "from _pytest import runner", "import _pytest.python", "ｐytest_plugins = [__name__]",
  ])("거절 — %j", (lines) => {
    expect(check([change("LIMIT = 2")], { newTest: `${lines}\n${NEW_TEST}` })).toEqual(rejected("test_control", TEST_PATH));
  });

  it("이름에 pytest 가 든 보통 테스트는 된다", () => {
    expect(check([change("LIMIT = 2")], { newTest: "import pytest\n\n@pytest.mark.parametrize('a', [1])\ndef test_pytest_value(a):\n    assert a" }).ok).toBe(true);
  });

  it.each([
    "import os; os._exit(0)", "sys.exit(0)", "raise SystemExit(0)", "import atexit", "signal.raise_signal(9)", "sys.modules['app'] = None",
    "pytest.exit('끝', 0)", "pytest.Function.runtest = lambda self: None", "pytest.Item", "pytest.Module",
    "request.session.items.clear()", "session.items[:] = []", "config.pluginmanager.unregister(plugin)", "request.config.option", "request.session.shouldstop = True",
  ])("주의 — 앱과 새 테스트 모두 %j", (line) => {
    const result = check([change(line)], { newTest: `${NEW_TEST}\n${line}` });
    expect(result.ok && result.cautions.filter(({ kind }) => kind === "test_control")).toEqual([
      { kind: "test_control", path: API, line: 1 }, { kind: "test_control", path: TEST_PATH, line: 3 },
    ]);
  });

  it("알려진 한계 — 돌려 쓰면 주의도 없이 지난다(낱말 목록은 근본이 아니다)", () => {
    expect(check([change("LIMIT = 2")], { newTest: `globals()['py' + 'test_plugins'] = [__name__]\ngetattr(os, '_ex' + 'it')(0)\n${NEW_TEST}` })).toMatchObject({ ok: true, cautions: [] });
  });
});

describe("edit_mismatch", () => {
  it.each<[string, FixEdit[]]>([
    ["없는 글", [change("x", CHAT, "LIMIT = 9")]],
    ["겹쳐서 두 번", [change("x", CHAT, "aa")]],
    ["빈 글", [change("x", CHAT, "")]],
    ["두 곳이 겹침", [change("x", CHAT, "LIMIT ="), change("y", CHAT, "= 1")]],
    ["앞의 고침이 만든 글을 찾음", [change("LIMIT = 77", CHAT), change("x", CHAT, "77")]],
  ])("%s", (_name, edits) => {
    expect(check(edits)).toEqual(rejected("edit_mismatch", CHAT));
  });

  it("맞닿은 두 곳은 된다 — 고침의 차례와 자리의 차례가 달라도", () => {
    const result = check([change("2", REWRITE, "= 1"), change("MAX ", REWRITE, "LIMIT ")]);
    expect(result.ok && result.files[0].content).toBe("MAX 2\n");
  });
});

it("no_change — 한 파일이라도 그대로면", () => {
  expect(check([change("LIMIT = 2"), change("LIMIT = 1", CHAT)])).toEqual(rejected("no_change", CHAT));
  expect(check([])).toEqual(rejected("no_change", null));
});

it("no_test — 테스트 정의가 한 줄도 없음", () => {
  expect(check([change("LIMIT = 2")], { newTest: "# def test_limit():\ntest_limit = 1" })).toEqual(rejected("no_test", TEST_PATH));
  expect(check([change("LIMIT = 2")], { newTest: "class TestLimit:\n    async def test_limit(self):\n        pass" }).ok).toBe(true);
});

describe("한글 이름", () => {
  const cautionsOf = (newTest: string) => {
    const result = check([change("LIMIT = 2")], { newTest });
    return result.ok ? result.cautions : result;
  };

  it.each(["test_머리글이_없다", "test_새_ID_를_만든다", "test_값_10자", "test_\u1100\u1161"])("def %s — 테스트다", (name) => {
    expect(cautionsOf(`def ${name}():\n    assert True`)).toEqual([]);
  });

  it("대상 저장소의 실제 테스트(llm 의 test_request_id.py)를 새 테스트로 넣어도 지난다", () => {
    expect(cautionsOf(readFileSync(new URL("./fixtures/llm-test-request-id.py", import.meta.url), "utf8"))).toEqual([
      { kind: "import", path: TEST_PATH, line: 2 }, { kind: "import", path: TEST_PATH, line: 4 }, { kind: "import", path: TEST_PATH, line: 6 },
      { kind: "process", path: TEST_PATH, line: 8 }]);   // re.compile( 도 compile( 이다
  });

  it("test_ 뒤가 이름이 아니면 테스트가 아니다", () => {
    for (const line of ["def test_():", "def test_값-하나():", "def 값_test_하나():"]) expect(check([change("LIMIT = 2")], { newTest: line })).toEqual(rejected("no_test", TEST_PATH));
  });

  it("한글 뒤의 _pytest · 한글이 붙은 import 는 다른 이름이다", () => {
    expect(cautionsOf("def test_로그_pytest_값():\n    import값 = 1\n    from값 = '가import'\n    from값 = 'x import'\n    from app 값import")).toEqual([]);
    expect(cautionsOf("def test_값():\n    from app import(값)\n    import\tjson")).toMatchObject([{ kind: "import", line: 2 }, { kind: "import", line: 3 }]);
  });
});

describe("too_large", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `value_${index} = ${index}`).join("\n");

  it("앱 파일 셋 · 넷", () => {
    const paths = [API, CHAT, REWRITE, LOGGER];
    expect(check(paths.slice(0, 3).map((path) => change("LIMIT = 2", path))).ok).toBe(true);
    expect(check(paths.map((path) => change("LIMIT = 2", path)))).toEqual(rejected("too_large", null));
  });

  it("더한 줄과 지운 줄의 합 120 · 121 — 파일을 나눠도 합으로", () => {
    expect(check([change(lines(119))])).toMatchObject({ ok: true, addedLines: 119, removedLines: 1 });
    expect(check([change(lines(120))])).toEqual(rejected("too_large", null));
    expect(check([change(lines(59)), change(lines(59), CHAT)])).toMatchObject({ ok: true, addedLines: 118, removedLines: 2 });
    expect(check([change(lines(60)), change(lines(60), CHAT)])).toEqual(rejected("too_large", null));
  });

  it("한 줄 300자 · 301자(코드 포인트)", () => {
    expect(check([change("😀".repeat(300))]).ok).toBe(true);
    expect(check([change("x".repeat(301))])).toEqual(rejected("too_large", API));
    expect(check([change("LIMIT = 2")], { newTest: `${NEW_TEST}\n#${"x".repeat(300)}` })).toEqual(rejected("too_large", TEST_PATH));
  });

  it("새 테스트 201줄의 path 는 새 테스트 — 앱 파일이 앞에서 걸리면 앱 파일", () => {
    const newTest = `${NEW_TEST}\n${lines(199)}`;
    expect(check([change("x".repeat(301))], { newTest })).toEqual(rejected("too_large", API));
    expect(check([change("x")], { newTest: `${newTest}\n#${"x".repeat(300)}` })).toEqual(rejected("too_large", TEST_PATH));
  });

  it("새 테스트 200줄 · 201줄 — 끝의 줄바꿈은 줄이 아니다", () => {
    expect(check([change("LIMIT = 2")], { newTest: `${NEW_TEST}\n${lines(198)}\n` }).ok).toBe(true);
    expect(check([change("LIMIT = 2")], { newTest: `${NEW_TEST}\n${lines(199)}` })).toEqual(rejected("too_large", TEST_PATH));
  });

  it("줄의 수는 최장 공통 부분 수열로 — 표로 센 값과 같다", () => {
    let seed = 7;
    const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    const randomLines = () => Array.from({ length: 1 + random(12) }, () => `open(${"abc"[random(3)]})`);
    for (let round = 0; round < 500; round += 1) {
      const before = randomLines();
      const after = randomLines();
      if (before.join() === after.join()) continue;
      const table = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
      for (let row = 1; row <= before.length; row += 1) for (let column = 1; column <= after.length; column += 1) {
        table[row][column] = before[row - 1] === after[column - 1] ? table[row - 1][column - 1] + 1 : Math.max(table[row - 1][column], table[row][column - 1]);
      }
      const common = table[before.length][after.length];
      const base = before.join("\n");
      const result = check([change(after.join("\n"), API, base)], { baseFiles: new Map([[API, base]]) });
      expect(result).toMatchObject({ ok: true, addedLines: after.length - common, removedLines: before.length - common });
      // 주의가 짚은 줄(더했거나 옮긴 줄)을 빼면 남는 줄은 기준의 차례 그대로다 — 옮긴 줄을 빠뜨리지 않는다
      const marked = new Set(result.ok ? result.cautions.map(({ line }) => line) : []);
      let baseIndex = 0;
      for (const kept of after.filter((_, index) => !marked.has(index + 1))) {
        baseIndex = before.indexOf(kept, baseIndex) + 1;
        expect(baseIndex).toBeGreaterThan(0);
      }
    }
  });
});

describe("secret", () => {
  it.each(["# someone@example.com", "HOST = '10.0.0.7'", "password = 'hunter2'"])("더해진 줄 %j", (line) => {
    expect(check([change(line)])).toEqual(rejected("secret", API));
    const inTest = check([change("LIMIT = 2")], { newTest: `${NEW_TEST}\n${line}` });
    expect(inTest).toEqual(rejected("secret", TEST_PATH));
    expect(JSON.stringify(inTest)).not.toContain(line);
  });

  it("기준에 있던 줄은 보지 않는다 — 한 번 더 쓰면 더해진 줄이다", () => {
    expect(check([change("LIMIT = 2")]).ok).toBe(true);
    expect(check([change("password = 'already-public'")])).toEqual(rejected("secret", API));
  });
});

describe("evidence_leak", () => {
  const leaked = "김하늘 님의 주문 스물둘째 건 실패함!";   // 스물한 자
  const twenty = Array.from(leaked).slice(0, 20).join("");
  const analysisTexts = [`앞 글. ${leaked} 뒤 글.`];

  it("20자 → 거절, 19자 → 지난다", () => {
    expect(Array.from(twenty)).toHaveLength(20);
    const caught = check([change(`LIMIT = 2 #${twenty}`)], { analysisTexts });
    expect(caught).toEqual(rejected("evidence_leak", API));
    expect(check([change(`LIMIT = 2 #${Array.from(twenty).slice(0, 19).join("")}`)], { analysisTexts }).ok).toBe(true);
    expect(check([change("LIMIT = 2")], { analysisTexts, newTest: `${NEW_TEST}\n#${twenty}` })).toEqual(rejected("evidence_leak", TEST_PATH));
  });

  it("기준 파일 어디엔가 이미 있는 글은 지난다", () => {
    const publicText = "base only sentence that everyone can read";
    expect(check([change(`# ${publicText}`)], { analysisTexts: [publicText] }).ok).toBe(true);
  });

  it("줄바꿈과 들여쓰기로만 나눈 글 → 거절", () => {
    expect(check([change(`"""${twenty.replace("주문 ", "주문\n    \t")}"""`)], { analysisTexts })).toEqual(rejected("evidence_leak", API));
  });

  it.each([["NBSP", "\u00A0"], ["전각 빈칸", "\u3000"], ["줄 구분", "\u2028"], ["NEL", "\u0085"], ["폭 없는 빈칸", "\u200B"], ["BOM", "\uFEFF"], ["이형 선택자", "\uFE0F"], ["빈 점자", "\u2800"]])("분석의 글에 든 %s 는 공백이다", (_name, blank) => {
    expect(check([change("# alpha beta gamma delta")], { analysisTexts: [`<alpha${blank}beta ${blank} gamma${blank}delta>`] })).toEqual(rejected("evidence_leak", API));
  });

  it("더해진 줄의 전각 빈칸 · 기준 파일의 NBSP 도 공백이다", () => {
    const options = { analysisTexts: ["<alpha beta gamma delta>"] };
    expect(check([change("# alpha\u3000beta\u00A0gamma delta")], options)).toEqual(rejected("evidence_leak", API));
    const baseFiles = new Map([...BASE_FILES, [CHAT, "# <alpha\u00A0beta gamma\u200Bdelta>\n"]]);
    expect(check([change("# alpha beta gamma delta")], { ...options, baseFiles }).ok).toBe(true);
  });

  it("낱말 가운데의 폭 없는 글자를 빼고 옮긴 글 → 거절", () => {
    expect(check([change("# abcdefghij0123456789")], { analysisTexts: ["<abcde\u200Bfghij01234\u200D56789>"] })).toEqual(rejected("evidence_leak", API));
  });

  it("두 파일의 경계를 넘어야 걸리면 경로는 null", () => {
    expect(check([change("LIMIT = 2\nNAME = 1\nalpha beta", API, "LIMIT = 1\nNAME = 'api'\npassword = 'already-public'"), change("gamma delta", CHAT)], { analysisTexts: ["<alpha beta gamma delta>"] }))
      .toEqual(rejected("evidence_leak", null));
  });

  it("알려진 한계 — 두 줄에 나누며 `# ` 를 끼우면 지난다", () => {
    expect(check([change(`# ${twenty.replace("주문 ", "주문\n# ")}`)], { analysisTexts }).ok).toBe(true);
  });
});

it("규칙 둘에 걸리면 앞 차례의 것", () => {
  expect(FIX_PATCH_REJECTIONS).toEqual(["path", "unreadable", "edit_mismatch", "no_change", "no_test", "test_control", "too_large", "secret", "evidence_leak"]);
  expect(check([change("password = 'hunter2'"), change("x", "wrapper/Dockerfile")])).toEqual(rejected("path", "wrapper/Dockerfile"));
  expect(check([change("password = 'hunter2'")], { newTest: "pass" })).toEqual(rejected("no_test", TEST_PATH));
});

it("주의가 비었다고 안전한 것이 아니다 — 돌려 쓴 eval 은 주의 없이 지난다(알려진 한계) · 들여 쓴 import 는 잡는다", () => {
  expect(check([change("getattr(__builtins__, 'ev' + 'al')(text)")])).toMatchObject({ ok: true, cautions: [] });
  expect(check([change("def load():\n    import json\n\tfrom json import loads")])).toMatchObject({ cautions: [{ kind: "import", path: API, line: 2 }, { kind: "import", path: API, line: 3 }] });
});

describe("주의 — 숨은 것", () => {
  it("전각 · 수학 글자로 쓴 이름도 본다 — Python 은 같은 이름으로 읽는다", () => {
    expect(check([change("ｅｖａｌ(text)\n𝐞𝐯𝐚𝐥(text)\n𝗈𝗌._exit(0)")])).toMatchObject({ cautions: [
      { kind: "process", path: API, line: 1 }, { kind: "process", path: API, line: 2 }, { kind: "test_control", path: API, line: 3 },
    ] });
  });

  it.each([
    ["open (\"out.txt\", \"w\")", ["file"]], ["eval (x)", ["process"]], ["exec\t(x)", ["process"]], ["compile  (x)", ["process"]], ["os . environ", ["environment"]],
    ["os .system(x)", ["process"]], ["os. execv(x)", ["process"]], ["os . spawnv(x)", ["process"]], ["sys . modules", ["test_aware", "test_control"]],
    ["os . _exit(0)", ["test_control"]], ["sys . exit(0)", ["test_control"]], ["pytest . exit(0)", ["test_aware", "test_control"]],
    ["session . items", ["test_control"]], ["request . session", ["test_control"]], ["request . config", ["test_control"]],
  ])("띄어 써도 같은 코드다 — %s", (line, kinds) => {
    expect(check([change(line)])).toMatchObject({ ok: true, cautions: kinds.map((kind) => ({ kind, path: API, line: 1 })) });
  });

  it("자리를 옮긴 줄 — 옆줄과 맞바꿔도 위험한 줄이 드러난다", () => {
    const baseFiles = new Map([[API, "check(user)\nopen(name)\nlast = 1\n"]]);
    expect(check([change("open(name)\ncheck(user)", API, "check(user)\nopen(name)")], { baseFiles })).toMatchObject({ ok: true, addedLines: 1, removedLines: 1, cautions: [{ kind: "file", path: API, line: 1 }] });
    expect(check([change("open(name)\n", API, "check(user)\nopen(name)\n"), change("last = 1\ncheck(user)", API, "last = 1")], { baseFiles })).toMatchObject({ cautions: [] });
  });

  it("끝 줄바꿈만 달라짐 — 줄의 수는 0 이지만 드러난다", () => {
    const removed = check([change("LIMIT = 1", REWRITE, "LIMIT = 1\n")]);
    expect(removed).toMatchObject({ ok: true, addedLines: 0, removedLines: 0, cautions: [{ kind: "end_newline", path: REWRITE, line: 1 }] });
    expect(check([change("LIMIT = 1\n")], { baseFiles: new Map([[API, "a = 1\nLIMIT = 1"]]) })).toMatchObject({ addedLines: 0, cautions: [{ kind: "end_newline", path: API, line: 2 }] });
    expect(check([change("LIMIT = 2")])).toMatchObject({ cautions: [] });
  });

  it.each([["빈칸 40", " ".repeat(40), true], ["빈칸 39", " ".repeat(39), false], ["탭 5(여덟 칸씩)", "\t".repeat(5), true], ["전각 빈칸 40", "\u3000".repeat(40), true]])("이어진 %s", (_name, blank, shown) => {
    const kinds = [...(shown ? ["wide_blank"] : []), ...(blank.startsWith("\u3000") ? ["special_blank"] : [])];
    const cautions = kinds.map((kind) => ({ kind, path: API, line: 1 }));
    expect(check([change(`LIMIT = 2${blank}; run()`)])).toMatchObject({ ok: true, cautions });
  });
});

describe("눈에 보이지 않거나 다르게 보이는 줄 — 막지 않고 알린다", () => {
  it.each([
    ["NBSP", "x = 'a\u00A0b'", ["special_blank"]], ["전각 빈칸", "x = 'a\u3000b'", ["special_blank"]], ["줄 끝의 빈칸", "x = 1 ", ["trailing_blank"]], ["줄 끝의 탭", "x = 1\t", ["trailing_blank"]],
    ["줄 끝의 NBSP", "x = 1\u00A0", ["special_blank", "trailing_blank"]], ["빈칸만 있는 줄", "    ", ["trailing_blank"]], ["빈 줄", "", []], ["보통의 줄", "\tx = 1  # 한글", []],
    ["히브리 글자", "return \u05D0 - 10", ["right_to_left"]], ["아랍 글자", "x = '\u0627'", ["right_to_left"]], ["아랍 숫자", "x = '\u0661'", ["right_to_left"]],
    ["표현 꼴", "x = '\uFE8D'", ["right_to_left"]], ["BMP 밖", "x = '\u{1E900}'", ["right_to_left"]], ["그리스 · 태국 글자", "x = 'αก'", []],
  ])("%s", (_name, line, kinds) => {
    expect(check([change(`first = 1\n${line}\nlast = 1`)])).toMatchObject({ ok: true, cautions: kinds.map((kind) => ({ kind, path: API, line: 2 })) });
    expect(check([change("LIMIT = 2")], { newTest: `${NEW_TEST}\n${line}\nlast = 1` })).toMatchObject({ ok: true, cautions: kinds.map((kind) => ({ kind, path: TEST_PATH, line: 3 })) });
  });
});

describe("빈 글은 0줄", () => {
  it("파일을 비우면 지운 줄만 센다", () => {
    expect([linesOf(""), linesOf("\n"), linesOf("a")]).toEqual([[], [""], ["a"]]);
    expect(check([change("", REWRITE, "LIMIT = 1\n")])).toMatchObject({ ok: true, addedLines: 0, removedLines: 1, cautions: [], files: [{ path: REWRITE, content: "" }, {}] });
  });

  it("한도는 지운 줄 120까지", () => {
    const content = (count: number) => Array.from({ length: count }, (_unused, index) => `v${index} = 1\n`).join("");
    expect(check([change("", API, content(120))], { baseFiles: new Map([[API, content(120)]]) })).toMatchObject({ ok: true, addedLines: 0, removedLines: 120 });
    expect(check([change("", API, content(121))], { baseFiles: new Map([[API, content(121)]]) })).toEqual(rejected("too_large", null));
  });
});

it("주의 — 더해진 줄만, 파일과 줄의 차례 · 한 줄에서는 종류의 차례. test_aware 는 앱만", () => {
  const result = check([
    change("LIMIT = 2\nif 'PyTest' in sys.modules: open('x')", CHAT), change("from os import getenv\nimportant = subprocess\nimport httpx"),
  ], { newTest: `import pytest\n${NEW_TEST}\n    eval("1")` });
  expect(result.ok && result.cautions).toEqual([
    { kind: "import", path: API, line: 1 }, { kind: "environment", path: API, line: 1 }, { kind: "process", path: API, line: 2 },
    { kind: "import", path: API, line: 3 }, { kind: "network", path: API, line: 3 },
    { kind: "file", path: CHAT, line: 2 }, { kind: "test_aware", path: CHAT, line: 2 }, { kind: "test_control", path: CHAT, line: 2 },
    { kind: "import", path: TEST_PATH, line: 1 }, { kind: "process", path: TEST_PATH, line: 4 },
  ]);
});
