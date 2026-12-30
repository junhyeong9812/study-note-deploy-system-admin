/** 테스트 전용 — 대상 저장소(llm)를 흉내 내는 가짜 GitHub 과 고칠 글. 모르는 경로와 GET 아닌 호출에는 던진다. 해시는 내용에서 진짜로 셈한다. */
import { createHash, generateKeyPairSync } from "node:crypto";
import { FIX_PROFILES, type TreeEntry } from "@/features/incident-fix/lib/fix-profile";
import { API_PATH, CHAT_PATH, LLM_OTHER_PATHS, LLM_READABLE_PATHS, VALIDATE_PATH, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

export const REPOSITORY = { owner: "junhyeong9812", name: "study-note-deploy-system-llm" };
export const REPOSITORY_API = `https://api.github.com/repos/${REPOSITORY.owner}/${REPOSITORY.name}`;
export const BASE_COMMIT = "a".repeat(40);
export const BASE_TREE = "b".repeat(40);
export const PINNED_SHAS = { "wrapper/Dockerfile": "d".repeat(40), "wrapper/run_tests.py": "e".repeat(40) };
/** 저장소 밖으로 나가면 안 되는 파일의 표지 — 이 blob 을 부르면 안 된다. */
export const ENVIRONMENT_FILE_SHA = "f".repeat(40);

export function gitBlobSha(content: string | Uint8Array): string {
  const bytes = Buffer.from(content);
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

export const CHAT_SOURCE = `${Array.from({ length: 12 }, (_unused, index) => `value_${index} = ${index}`).join("\n")}\ndef answer(limit):\n    return limit\n`;

export interface FakeGitHub {
  files: Map<string, string | Uint8Array>;
  commit: string;
  entries: TreeEntry[];
  truncated: boolean;
  pullRequests: unknown[];
  checkRuns: unknown[];
  pullRequest: unknown;
  /** 부른 것 — `<METHOD> <저장소 아래의 경로와 조건>` */
  calls: string[];
  headers: Headers[];
  /** 경로의 앞부분 → 대신 돌려줄 답 */
  overrides: Map<string, () => Response | Promise<Response>>;
  respond: (url: URL, init: RequestInit) => Promise<Response>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function treeEntriesFor(files: ReadonlyMap<string, string | Uint8Array>): TreeEntry[] {
  const { githubBlobs } = llmProfile();
  const others = LLM_OTHER_PATHS.map((path) => ({
    path, mode: "100644", type: "blob",
    sha: githubBlobs[path] ?? (path === "ollama/.env" ? ENVIRONMENT_FILE_SHA : PINNED_SHAS[path as "wrapper/Dockerfile"] ?? gitBlobSha(path)),
  }));
  return [
    { path: "wrapper", mode: "040000", type: "tree", sha: gitBlobSha("wrapper") },
    ...others, { path: "wrapper/run_tests.py", mode: "100644", type: "blob", sha: PINNED_SHAS["wrapper/run_tests.py"] },
    ...[...files].map(([path, content]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(content) })),
  ];
}

export function createFakeGitHub(): FakeGitHub {
  const files = new Map<string, string | Uint8Array>(LLM_READABLE_PATHS.map((path) => [path, `# ${path}\n`]));
  files.set(CHAT_PATH, CHAT_SOURCE);
  files.set(API_PATH, "import json\n\ndef run():\n    return json.dumps({})\n");
  files.set(VALIDATE_PATH, "LIMIT = 10\n");
  const github: FakeGitHub = {
    files, commit: BASE_COMMIT, entries: treeEntriesFor(files), truncated: false, pullRequests: [], checkRuns: [], pullRequest: null, calls: [], headers: [], overrides: new Map(),
    async respond(url, init) {
      if (!url.href.startsWith(`${REPOSITORY_API}/`)) throw new Error(`다른 저장소를 불렀다: ${url.href}`);
      const path = url.href.slice(REPOSITORY_API.length);
      if ((init.method ?? "GET") !== "GET") throw new Error(`읽기가 아닌 호출: ${init.method} ${path}`);
      github.calls.push(`GET ${path}`);
      github.headers.push(new Headers(init.headers));
      init.signal?.throwIfAborted();
      for (const [prefix, answer] of github.overrides) if (path.startsWith(prefix)) return answer();
      if (path === "/git/ref/heads/main") return json({ ref: "refs/heads/main", object: { type: "commit", sha: github.commit } });
      if (/^\/git\/commits\/[0-9a-f]{40}$/.test(path)) return json({ sha: path.slice(-40), tree: { sha: BASE_TREE } });
      if (path === `/git/trees/${BASE_TREE}?recursive=1`) return json({ sha: BASE_TREE, tree: github.entries, truncated: github.truncated });
      if (path.startsWith("/git/blobs/")) {
        const sha = path.slice("/git/blobs/".length);
        const content = [...github.files.values()].find((candidate) => gitBlobSha(candidate) === sha);
        if (content === undefined) throw new Error("읽기 목록 밖의 blob 을 불렀다");
        return json({ sha, encoding: "base64", content: Buffer.from(content).toString("base64").replace(/.{60}/g, "$&\n") });
      }
      if (path === "/pulls?state=open&base=main&per_page=100") return json(github.pullRequests);
      if (/^\/pulls\/\d+$/.test(path)) return json(github.pullRequest);
      if (/^\/commits\/[0-9a-f]{40}\/check-runs\?check_name=test$/.test(path)) return json({ total_count: github.checkRuns.length, check_runs: github.checkRuns });
      throw new Error(`모르는 경로: ${path}`);
    },
  };
  return github;
}

/** 검사의 정의를 사람이 읽은 것처럼 프로필의 해시를 채운다. 되돌리는 함수를 돌려준다. */
export function fillPinnedBlobs(): () => void {
  const profile = FIX_PROFILES.llm as { pinnedBlobs: Record<string, string> };
  const original = profile.pinnedBlobs;
  profile.pinnedBlobs = PINNED_SHAS;
  return () => { profile.pinnedBlobs = original; };
}

/** 실행 자리의 네 칸 — 채팅의 마지막 두 줄을 고친다. */
export function rawFixAnswer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    decision: "fix", reason: "한도를 넘는 값을 막았다",
    edits: [{ path: CHAT_PATH, old_text: "    return limit\n", new_text: "    return min(limit, 10)\n" }],
    new_test: "from app.usecase.chat import answer\n\n\ndef test_answer_is_limited():\n    assert answer(99) == 10\n",
    ...overrides,
  };
}

export const NO_FIX_ANSWER = { decision: "no_fix", reason: "코드가 아니라 설정의 문제다", edits: [], new_test: "" };

export function fakePrivateKeyBase64(modulusLength = 2_048): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength });
  return Buffer.from(privateKey.export({ type: "pkcs1", format: "pem" })).toString("base64");
}
