/** 300초를 넘게 기다리는 요청 — 진짜 로컬 HTTP 서버로. 전역 fetch 를 쓰지 않는 것이 이 모듈의 까닭이다. */
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { isConnectFailure } from "@/features/deploy-redeploy/lib/redeploy-accept-client";
import { LONG_HTTP_RESPONSE_MAXIMUM_BYTES, longHttpRequest } from "@/features/incident-fix/server/long-http-request";

const servers: Server[] = [];

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
});

describe("longHttpRequest", () => {
  it("본문과 머리글을 보내고 답을 돌려준다 — 전역 fetch 는 부르지 않는다", async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal("fetch", globalFetch);
    const origin = await serve((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, { "content-type": "application/json", "x-seen": `${request.method} ${request.url} ${request.headers["x-secret"]}` });
        response.end(Buffer.concat(chunks));
      });
    });
    const response = await longHttpRequest(`${origin}/runs`, { method: "POST", headers: { "X-Secret": "s" }, body: "{\"글\":1}" });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-seen")).toBe("POST /runs s");
    expect(await response.text()).toBe("{\"글\":1}");
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("리다이렉트를 따르지 않는다", async () => {
    const visited: string[] = [];
    const origin = await serve((request, response) => {
      visited.push(request.url ?? "");
      response.writeHead(302, { location: "/elsewhere" }).end();
    });
    expect((await longHttpRequest(`${origin}/runs`, { method: "GET" })).status).toBe(302);
    expect(visited).toEqual(["/runs"]);
  });

  it("본문이 없는 상태도 답이다", async () => {
    const origin = await serve((_request, response) => { response.writeHead(204).end(); });
    expect((await longHttpRequest(origin, {})).status).toBe(204);
  });

  it("답 없이 닫힌 연결은 실패다 — 101 을 받으면 오류도 답도 없이 닫힌다", async () => {
    const origin = await serve((request) => { request.socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"); });
    const signal = new AbortController().signal;
    const error = await Promise.race([longHttpRequest(origin, { signal }).catch((caught: unknown) => caught), new Promise((resolve) => { setTimeout(resolve, 1_000, "끝나지 않음"); })]);
    expect(error).toBeInstanceOf(TypeError);
    expect(isConnectFailure(error, signal)).toBe(false);
  });

  it("signal 로 끊는다 — 머리글을 기다릴 때도 본문을 받을 때도", async () => {
    for (const listener of [() => undefined, ((_request, response) => { response.writeHead(200); response.write("앞"); }) as RequestListener]) {
      const origin = await serve(listener);
      const signal = AbortSignal.timeout(50);
      const error = await longHttpRequest(origin, { signal }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TypeError);
      expect(isConnectFailure(error, signal)).toBe(false);
    }
  });

  it("본문이 2MiB 를 넘으면 받지 않는다", async () => {
    const origin = await serve((_request, response) => { response.end(Buffer.alloc(LONG_HTTP_RESPONSE_MAXIMUM_BYTES + 1)); });
    await expect(longHttpRequest(origin, {})).rejects.toBeInstanceOf(TypeError);
    const exact = await serve((_request, response) => { response.end(Buffer.alloc(LONG_HTTP_RESPONSE_MAXIMUM_BYTES)); });
    expect((await (await longHttpRequest(exact, {})).arrayBuffer()).byteLength).toBe(LONG_HTTP_RESPONSE_MAXIMUM_BYTES);
  });

  it("연결하지 못한 것을 isConnectFailure 가 알아보고, 받다가 끊긴 것과 가른다", async () => {
    const origin = await serve(() => undefined);
    await new Promise((resolve) => { servers.pop()!.close(resolve); });
    const signal = new AbortController().signal;
    expect(isConnectFailure(await longHttpRequest(origin, { signal }).catch((error: unknown) => error), signal)).toBe(true);
    const broken = await serve((request) => { request.socket.destroy(); });
    expect(isConnectFailure(await longHttpRequest(broken, { signal }).catch((error: unknown) => error), signal)).toBe(false);
  });
});
