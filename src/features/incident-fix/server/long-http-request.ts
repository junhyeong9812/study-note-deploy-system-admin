/** 300초를 넘게 기다릴 수 있는 HTTP 요청 — 전역 fetch 는 응답 머리글을 300초까지만 기다린다. 실행 자리의 용도 fix 만 쓴다.
 * 리다이렉트를 따르지 않는다. 본문까지 받은 뒤에 답한다. 실패는 fetch 와 같은 꼴(TypeError 의 cause 에 원래 오류)이라 isConnectFailure 가 알아본다. */
import "server-only";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { FetchLike } from "@/features/auth/lib/types";

export const LONG_HTTP_RESPONSE_MAXIMUM_BYTES = 2 * 1024 * 1024;
/** 연결을 맺는 데만 거는 기한 — 없으면 답이 없는 주소에서 전체 기한까지 기다린다. */
const CONNECT_TIMEOUT_MILLISECONDS = 10_000;
/** 답을 기다리는 몇 분 동안 가운데 장비가 조용한 연결을 버리지 않게. */
const KEEP_ALIVE_PROBE_MILLISECONDS = 30_000;
/** 본문을 가질 수 없는 상태 — Response 가 본문을 받지 않는다. */
const BODILESS_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

async function boundedBody(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of message as AsyncIterable<Buffer>) {
    totalBytes += chunk.byteLength;
    if (totalBytes > LONG_HTTP_RESPONSE_MAXIMUM_BYTES) throw new Error("response body is too large");   // 반복을 벗어나면 연결도 끊긴다
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function responseOf(message: IncomingMessage): Promise<Response> {
  const body = await boundedBody(message);
  const headers = new Headers();
  for (const [name, values] of Object.entries(message.headersDistinct)) for (const value of values ?? []) headers.append(name, value);
  const status = message.statusCode ?? 0;
  return new Response(BODILESS_STATUSES.has(status) ? null : new Uint8Array(body), { status, headers });
}

export const longHttpRequest: FetchLike = (input, init) => new Promise((resolve, reject) => {
  const fail = (error: unknown) => reject(new TypeError("long http request failed", { cause: error }));
  const url = new URL(input);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const request = send(url, {
    method: init.method ?? "GET",
    headers: Object.fromEntries(new Headers(init.headers)),
    signal: init.signal ?? undefined,
    agent: false,   // 상대가 이미 닫은 연결을 다시 쓰지 않게 — 드문 호출이라 새로 맺는다
  });
  const connectTimer = setTimeout(() => {
    request.destroy(Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }));   // isConnectFailure 가 아는 낱말
  }, CONNECT_TIMEOUT_MILLISECONDS);
  request.once("socket", (socket) => {
    socket.setKeepAlive(true, KEEP_ALIVE_PROBE_MILLISECONDS);
    socket.once("connect", () => clearTimeout(connectTimer));
  });
  let hasResponse = false;
  request.once("close", () => {
    clearTimeout(connectTimer);
    if (!hasResponse) fail(new Error("closed without a response"));   // 101 을 받으면 Node 는 오류 없이 닫기만 한다
  });
  request.on("error", fail);
  request.once("response", (message) => {
    hasResponse = true;
    responseOf(message).then(resolve, fail);
  });
  request.end(typeof init.body === "string" ? init.body : undefined);
});
