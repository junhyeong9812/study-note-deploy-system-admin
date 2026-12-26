/** 테스트 전용 — 가입 신청 화면의 시험이 함께 쓰는 것 셋.
 * ① 가짜 backend: /internal/accounts 의 계약(비밀값 → 꼴 → 있는지 → 허용 목록 → 바꿈의 짝 → 본 상태)을 그대로 하고, 받은 요청과 실제로 바뀐 횟수를 남긴다.
 * ② HTML 읽기: 그려진 글을 나무로 바꿔 폼 · 줄 · 글을 찾는다(새 의존성 없이).
 * ③ 폼 보내기: 바꾸는 길의 주소와 칸 이름은 정해져 있지 않으므로 화면이 그린 action 과 숨은 칸을 그대로 읽어, src/app 에서 그 주소의 route 를 찾아 부른다. */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { APP_DIRECTORY, FAKE_ORIGIN } from "@/features/auth/lib/test-fakes";
import { UPSTREAM_RAW_MARKER, jsonBody } from "@/shared/lib/upstream-test-fakes";

export const FAKE_ACCOUNT_ADMIN_SECRET = "fake-account-admin-secret-marker-g85-0123456789";
export const ACCOUNT_ADMIN_SECRET_HEADER = "x-account-admin-secret";
export const ACCOUNTS_PAGE_FILE = join(APP_DIRECTORY, "accounts/page.tsx");

/* ① 가짜 backend */

export type AccountStatus = "pending" | "approved" | "rejected" | "suspended";
export interface BackendAccount {
  id: number;
  github_id: number;
  github_login: string | null;
  status: AccountStatus;
  applied_at: string;
  status_changed_at: string | null;
  last_login_at: string;
  allowed_by_configuration: boolean;
}

/** 사람마다의 번호는 다른 글에 우연히 나오지 않게 길게 둔다 */
export const PENDING_ID = 710001;
export const PENDING_LATER_ID = 710002;
export const APPROVED_ID = 710003;
export const REJECTED_ID = 710004;
export const SUSPENDED_ID = 710005;
export const CONFIGURED_ID = 710006;

export function backendAccount(overrides: Partial<BackendAccount> & Pick<BackendAccount, "id">): BackendAccount {
  return {
    github_id: overrides.id + 90_000_000, github_login: `user-${overrides.id}`, status: "pending", applied_at: "2026-12-20T01:02:03Z",
    status_changed_at: null, last_login_at: "2026-12-20T01:02:03Z", allowed_by_configuration: false, ...overrides,
  };
}

export function defaultAccounts(): BackendAccount[] {
  return [
    backendAccount({ id: PENDING_ID, applied_at: "2026-12-20T01:02:03Z" }),
    backendAccount({ id: PENDING_LATER_ID, applied_at: "2026-12-21T01:02:03Z" }),
    backendAccount({ id: CONFIGURED_ID, applied_at: "2026-12-19T01:02:03Z", allowed_by_configuration: true }),
    backendAccount({ id: APPROVED_ID, status: "approved", applied_at: "2026-12-18T01:02:03Z", status_changed_at: "2026-12-18T02:00:00Z" }),
    backendAccount({ id: REJECTED_ID, status: "rejected", applied_at: "2026-12-17T01:02:03Z", status_changed_at: "2026-12-17T02:00:00Z" }),
    backendAccount({ id: SUSPENDED_ID, status: "suspended", applied_at: "2026-12-16T01:02:03Z", status_changed_at: "2026-12-16T02:00:00Z" }),
  ];
}

export interface RecordedRequest { method: string; path: string; search: string; headers: Headers; body: unknown }
type Respond = () => Response | Promise<Response>;

const ALLOWED_TRANSITIONS: Readonly<Record<AccountStatus, readonly string[]>> = {
  pending: ["approved", "rejected"], rejected: ["approved"], approved: ["suspended"], suspended: ["approved"],
};
const STATUSES = Object.keys(ALLOWED_TRANSITIONS);

/** 거절의 봉투 — detail 에 원문 표식을 넣어 화면이나 로그로 흘리면 걸리게 한다 */
export const backendRefusal = (status: number, code: string) =>
  jsonBody({ success: false, error: { code, detail: `${UPSTREAM_RAW_MARKER} ${FAKE_ACCOUNT_ADMIN_SECRET}` } }, status);

export function createFakeAccountsBackend() {
  const backend = {
    accounts: defaultAccounts(),
    pendingLimit: 50,
    loginAvailable: true,
    truncated: false,
    requests: [] as RecordedRequest[],
    /** 실제로 바뀐 횟수(상태 바꿈 + 삭제) */
    applied: 0,
    /** 읽기 · 바꾸기의 답을 갈아 끼운다. `afterApplying` 이면 바꾼 뒤에 그 답을 준다 */
    listAnswer: null as Respond | null,
    changeAnswer: null as Respond | null,
    afterApplying: false,
    changes: () => backend.requests.filter((request) => request.method !== "GET"),
    account: (id: number) => backend.accounts.find((account) => account.id === id),
    list: () => ({
      accounts: backend.accounts, pending_count: backend.accounts.filter((account) => account.status === "pending" && !account.allowed_by_configuration).length,
      pending_limit: backend.pendingLimit, login_available: backend.loginAvailable, truncated: backend.truncated,
    }),
    fetch: async (url: URL, init: RequestInit): Promise<Response> => {
      const method = (init.method ?? "GET").toUpperCase();
      const text = init.body === undefined || init.body === null ? null : String(init.body);
      const headers = new Headers(init.headers);
      const request: RecordedRequest = { method, path: url.pathname, search: url.search, headers, body: text === null ? null : JSON.parse(text) };
      backend.requests.push(request);
      if (headers.get(ACCOUNT_ADMIN_SECRET_HEADER) !== FAKE_ACCOUNT_ADMIN_SECRET) return backendRefusal(401, "unauthorized");
      if (method === "GET" && url.pathname === "/internal/accounts") {
        return backend.listAnswer === null ? jsonBody({ success: true, data: backend.list() }) : backend.listAnswer();
      }
      if (backend.changeAnswer !== null && !backend.afterApplying) return backend.changeAnswer();
      const answer = change(request);
      return backend.changeAnswer === null ? answer : backend.changeAnswer();
    },
  };

  function change({ method, path, search, body }: RecordedRequest): Response {
    const match = /^\/internal\/accounts\/([1-9]\d*)(\/status)?$/.exec(path);
    if (match === null) return backendRefusal(400, "invalid_request");
    const removing = method === "DELETE" && match[2] === undefined;
    if (!removing && !(method === "POST" && match[2] !== undefined)) return backendRefusal(400, "invalid_request");
    const { from, to } = removing ? { from: new URLSearchParams(search).get("from"), to: null } : (body ?? {}) as { from?: unknown; to?: unknown };
    if (!STATUSES.includes(String(from)) || (!removing && !STATUSES.includes(String(to)))) return backendRefusal(400, "invalid_request");
    const account = backend.account(Number(match[1]));
    if (account === undefined) return backendRefusal(404, "account_not_found");
    if (account.allowed_by_configuration) return backendRefusal(409, "allowed_by_configuration");
    if (!removing && !ALLOWED_TRANSITIONS[from as AccountStatus].includes(String(to))) return backendRefusal(422, "transition_not_allowed");
    if (account.status !== from) return backendRefusal(409, "status_changed");
    backend.applied += 1;
    if (removing) {
      backend.accounts = backend.accounts.filter((each) => each !== account);
      return jsonBody({ success: true, data: { deleted: true } });
    }
    account.status = to as AccountStatus;
    account.status_changed_at = "2026-12-26T03:00:00Z";
    return jsonBody({ success: true, data: { account } });
  }
  return backend;
}
export type FakeAccountsBackend = ReturnType<typeof createFakeAccountsBackend>;

/* ② HTML 읽기 */

export interface HtmlElement { tag: string; attributes: Record<string, string>; children: (HtmlElement | string)[]; parent: HtmlElement | null }
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function unescapeHtml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");
}

export function parseHtml(html: string): HtmlElement {
  const root: HtmlElement = { tag: "#root", attributes: {}, children: [], parent: null };
  let current = root;
  for (const [, comment, closing, tagName, attributeText, text] of html.replace(/^<!doctype[^>]*>/i, "")
    .matchAll(/(<!--[\s\S]*?-->)|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g)) {
    if (comment !== undefined) continue;
    if (text !== undefined) { current.children.push(unescapeHtml(text)); continue; }
    const tag = tagName.toLowerCase();
    if (closing === "/") {
      let open: HtmlElement | null = current;
      while (open !== null && open.tag !== tag) open = open.parent;
      if (open?.parent) current = open.parent;
      continue;
    }
    const attributes: Record<string, string> = {};
    for (const [, name, quoted, singleQuoted] of attributeText.matchAll(/([^\s=/"']+)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) {
      attributes[name.toLowerCase()] = unescapeHtml(quoted ?? singleQuoted ?? "");
    }
    const element: HtmlElement = { tag, attributes, children: [], parent: current };
    current.children.push(element);
    if (!VOID_TAGS.has(tag)) current = element;
  }
  return root;
}

export function findAll(element: HtmlElement, matches: (candidate: HtmlElement) => boolean): HtmlElement[] {
  return element.children.flatMap((child) => (typeof child === "string" ? [] : [...(matches(child) ? [child] : []), ...findAll(child, matches)]));
}
export const byTag = (element: HtmlElement, ...tags: string[]) => findAll(element, (candidate) => tags.includes(candidate.tag));

export function textOf(element: HtmlElement, skip: (candidate: HtmlElement) => boolean = () => false): string {
  const collect = (each: HtmlElement): string => each.children.map((child) => (typeof child === "string" ? child : skip(child) ? "" : ` ${collect(child)} `)).join("");
  return collect(element).replace(/\s+/g, " ").trim();
}
export const htmlText = (html: string) => textOf(parseHtml(html));

/** 한 사람의 줄 — 그 사람의 GitHub 번호가 든 가장 안쪽의 tr · li · article */
export function accountRow(html: string, id: number): HtmlElement {
  const githubId = String(backendAccount({ id }).github_id);
  const rows = findAll(parseHtml(html), (candidate) => ["tr", "li", "article"].includes(candidate.tag) && textOf(candidate).includes(githubId));
  const row = rows.at(-1);
  expect(row, `계정 ${id}(GitHub 번호 ${githubId})의 줄(tr · li · article)이 없다`).toBeDefined();
  return row!;
}

/** 줄의 글과 그 줄을 감싼 칸의 제목 — 상태가 줄에 적혔든 묶음의 제목에 적혔든 읽는다(폼의 단추 글은 뺀다) */
export function rowContextText(row: HtmlElement): string {
  const withoutForms = textOf(row, (candidate) => candidate.tag === "form");
  const headings: string[] = [];
  for (let around = row.parent; around !== null; around = around.parent) {
    if (around.tag !== "section") continue;
    const heading = byTag(around, "h2", "h3")[0];
    if (heading !== undefined) headings.push(textOf(heading));
  }
  return [withoutForms, ...headings].join(" ");
}

/* ③ 폼 보내기 */

/** 단추 하나를 눌렀을 때 브라우저가 보낼 것 */
export interface Submission { action: string; method: string; label: string; fields: [string, string][]; asksPassword: boolean }

export function submissionsOf(html: string): Submission[] {
  return byTag(parseHtml(html), "form").flatMap((form) => {
    const inputs = byTag(form, "input").filter((input) => input.attributes.name !== undefined);
    const asksPassword = inputs.some((input) => input.attributes.type === "password");
    const fields = inputs.filter((input) => input.attributes.type !== "password").map((input): [string, string] => [input.attributes.name, input.attributes.value ?? ""]);
    return byTag(form, "button").filter((button) => (button.attributes.type ?? "submit") === "submit").map((button) => ({
      action: button.attributes.formaction ?? form.attributes.action ?? "", method: (form.attributes.method ?? "get").toLowerCase(), asksPassword,
      label: `${textOf(button)} ${button.attributes["aria-label"] ?? ""}`.trim(),
      fields: button.attributes.name === undefined ? fields : [...fields, [button.attributes.name, button.attributes.value ?? ""] as [string, string]],
    }));
  });
}

/** 주소와 칸에서 글자까지 같은 값만 바꾼다(주소는 조각과 질의의 값) — 폼을 꾸며 보내는 사람이 하는 일 */
export function withValue(submission: Submission, value: string, replacement: string): Submission {
  let replaced = 0;
  const swap = (each: string) => { if (each !== value) return each; replaced += 1; return replacement; };
  const url = new URL(submission.action, FAKE_ORIGIN);
  const path = url.pathname.split("/").map((segment) => swap(segment)).join("/");
  const query = new URLSearchParams([...url.searchParams].map(([name, each]) => [name, swap(each)])).toString();
  const fields = submission.fields.map(([name, each]): [string, string] => [name, swap(each)]);
  expect(replaced, `폼에 값 ${value} 가 없다`).toBeGreaterThan(0);
  return { ...submission, action: `${path}${query === "" ? "" : `?${query}`}`, fields };
}

function carries(submission: Submission, value: string): boolean {
  const url = new URL(submission.action, FAKE_ORIGIN);
  return [...url.pathname.split("/"), ...url.searchParams.values(), ...submission.fields.map(([, each]) => each)].includes(value);
}

export const accountSubmissions = (html: string, id: number) => submissionsOf(html).filter((submission) => carries(submission, String(id)));

export type Operation = "approve" | "reject" | "suspend" | "delete";

/** 그 사람의 줄에서 할 수 있는 일 하나 — 단추의 글(삭제 · 거절)로 가르고, 남는 하나가 그 상태의 바꿈이다 */
export function submissionFor(html: string, id: number, operation: Operation): Submission {
  const all = accountSubmissions(html, id);
  const isDelete = (each: Submission) => /삭제|지우/.test(each.label);
  const isReject = (each: Submission) => /거절/.test(each.label) && !/승인/.test(each.label);
  const found = all.filter((each) => (operation === "delete" ? isDelete(each) : operation === "reject" ? isReject(each) && !isDelete(each) : !isDelete(each) && !isReject(each)));
  expect(found.map((each) => each.label), `계정 ${id} 의 ${operation} 단추(있는 단추: ${all.map((each) => each.label).join(" · ") || "없음"})`).toHaveLength(1);
  expect(found[0].method, "바꾸는 폼의 method").toBe("post");
  return found[0];
}

/** 확인 화면의 폼(비밀번호 칸이 있는 것) */
export function confirmationIn(html: string): Submission {
  const found = submissionsOf(html).filter((submission) => submission.asksPassword);
  expect(found, `비밀번호를 묻는 폼 — 화면의 글: ${htmlText(html).slice(0, 200)}`).toHaveLength(1);
  return found[0];
}
/** 확인 화면이 더한 확인 값 — 앞 폼에 없던 칸 가운데 가장 긴 값(칸의 이름은 정해져 있지 않다) */
export function confirmationField(first: Submission, confirmation: Submission): [string, string] {
  const added = confirmation.fields.filter(([name, value]) => !first.fields.some(([firstName, firstValue]) => firstName === name && firstValue === value));
  const longest = added.sort((left, right) => right[1].length - left[1].length)[0];
  expect(longest?.[1].length ?? 0, "확인 값의 칸").toBeGreaterThan(20);
  return longest;
}

/** src/app 에서 이 주소를 받는 route 파일과 동적 조각의 값 */
function routeFor(pathname: string): { file: string; params: Record<string, string> } | null {
  const walk = (directory: string, segments: string[], params: Record<string, string>): { file: string; params: Record<string, string> } | null => {
    if (segments.length === 0) {
      const file = join(directory, "route.ts");
      return existsSync(file) ? { file, params } : null;
    }
    const [segment, ...rest] = segments;
    const names = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    if (names.includes(segment)) {
      const exact = walk(join(directory, segment), rest, params);
      if (exact !== null) return exact;
    }
    for (const name of names) {
      const dynamic = /^\[(\w+)\]$/.exec(name)?.[1];
      if (dynamic === undefined) continue;
      const found = walk(join(directory, name), rest, { ...params, [dynamic]: decodeURIComponent(segment) });
      if (found !== null) return found;
    }
    return null;
  };
  return walk(APP_DIRECTORY, pathname.split("/").filter(Boolean), {});
}

export interface SendOptions { password?: string; origin?: string | null; contentType?: string | null; rawBody?: string }

/** 폼을 보낸다 — 화면이 그린 action 의 route 를 middleware 없이 바로 부른다 */
export async function send(submission: Submission, { password, origin = FAKE_ORIGIN, contentType = "application/x-www-form-urlencoded", rawBody }: SendOptions = {}): Promise<Response> {
  const url = new URL(submission.action, FAKE_ORIGIN);
  expect(url.origin, "폼이 가는 곳").toBe(FAKE_ORIGIN);
  const route = routeFor(url.pathname);
  expect(route, `폼의 action ${url.pathname} 을 받는 route 가 없다`).not.toBeNull();
  const headers = new Headers({ "x-real-ip": "198.51.100.77", "user-agent": "FakeBrowser/1.0" });
  if (origin !== null) headers.set("origin", origin);
  if (contentType !== null) headers.set("content-type", contentType);
  const body = rawBody ?? new URLSearchParams([...submission.fields, ...(password === undefined ? [] : [["password", password]])]).toString();
  const module = await import(/* @vite-ignore */ route!.file);
  expect(module.POST, `${url.pathname} 의 POST`).toBeTypeOf("function");
  // 글자열 몸은 Content-Type 을 저절로 붙이므로 바이트로 보낸다
  return module.POST(new Request(url, { method: "POST", headers, body: new TextEncoder().encode(body) }), { params: Promise.resolve(route!.params) });
}
