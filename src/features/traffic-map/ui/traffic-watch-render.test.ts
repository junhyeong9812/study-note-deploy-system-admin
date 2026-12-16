/** 감시의 표시를 실제로 렌더해(TrafficMapBody → HTML) data 속성 · 글자 · 읽히는 이름을 본다 — 명세 traffic-map-flow 2절 task 03b 가운데 화면에 닿는 것.
 * 사건은 서버가 보내는 꼴(JSON)을 브라우저의 해석기(reduceTrafficMapStream)로 다시 읽은 뒤 그린다.
 * 이 저장소의 테스트에는 DOM 이 없다 — 칩을 누를 수 없으므로:
 * - 열린 자세히 보기: React 의 useState 만 바꿔(panelSwitch.selection 이 있으면 첫 값 null 을 그 고름으로) 열린 상태를 그린다.
 *   이 화면에서 첫 값이 null 인 useState 는 자세히 보기의 고름 하나다(TrafficMapBody).
 * - 키보드: JSX 가 만드는 요소의 props 를 붙잡아(react/jsx-runtime 을 감싼다) 칩 · 묶음 · 그림 둘레의 onKeyDown 을 실제로 부르고, 고름을 바꾸는 setter 가
 *   무엇으로 불리는지 본다. 포커스가 칩으로 돌아가는 것은 브라우저가 있어야 볼 수 있다(여기서 고정하지 않는다). */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const panelSwitch = vi.hoisted(() => ({
  selection: undefined as unknown,
  setterCalls: [] as { initial: unknown; value: unknown }[],
  captured: [] as { type: unknown; props: Record<string, unknown> }[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = ((initial: unknown) => {
    const record = (value: unknown) => { panelSwitch.setterCalls.push({ initial, value }); };
    if (initial === null && panelSwitch.selection !== undefined) return [panelSwitch.selection, record];
    const [value] = actual.useState(initial);
    return [value, record];
  }) as typeof actual.useState;
  return { ...actual, default: { ...actual, useState }, useState };
});

/** 요소마다 props 를 남긴다(키보드 · 누름의 처리기를 부르려고) — 만드는 요소는 그대로. */
function captureRuntime(actual: Record<string, unknown>) {
  const wrap = (create: unknown) => (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
    if (props !== null && typeof props === "object" && ("onKeyDown" in props || "data-watch-key" in props)) panelSwitch.captured.push({ type, props });
    return (create as (...parts: unknown[]) => unknown)(type, props, ...rest);
  };
  return { ...actual, ...(actual.jsx ? { jsx: wrap(actual.jsx) } : {}), ...(actual.jsxs ? { jsxs: wrap(actual.jsxs) } : {}), ...(actual.jsxDEV ? { jsxDEV: wrap(actual.jsxDEV) } : {}) };
}
vi.mock("react/jsx-runtime", async (importOriginal) => captureRuntime(await importOriginal<Record<string, unknown>>()));
vi.mock("react/jsx-dev-runtime", async (importOriginal) => captureRuntime(await importOriginal<Record<string, unknown>>()));

import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import { eventOf } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import {
  alertMonitorsData, envelope, observeWatchRulesData, productionLogSilentServices, productionWatchContainers, productionWatchView,
} from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import { TrafficMapBody } from "@/features/traffic-map/ui/TrafficMapBody";
import { jsonBody } from "@/shared/lib/upstream-test-fakes";

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;

afterEach(() => {
  panelSwitch.selection = undefined;
  panelSwitch.setterCalls.length = 0;
  panelSwitch.captured.length = 0;
});

async function markup(element: unknown): Promise<string> {
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(element);
}

/** 서버가 보내는 사건(JSON) → 브라우저의 해석 → 본문의 HTML. selection 이 있으면 자세히 보기가 열린 상태로. */
async function render(view: TrafficMapView, selection?: { kind: "chip"; server: string; name: string } | { kind: "group"; server: string; groupKey: string }): Promise<string> {
  const state = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view)) });
  expect(state.brokenEvents, "사건이 브라우저의 해석을 지나야 한다").toBe(0);
  panelSwitch.selection = selection;
  try {
    return await markup(createElement(TrafficMapBody, { range: "5m", state }));
  } finally {
    panelSwitch.selection = undefined;
  }
}

function decode(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function attributesOf(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g)].map((match) => [match[1], decode(match[2])]));
}

function svgOf(html: string): string {
  const match = /<svg[^>]*data-traffic-figure[\s\S]*?<\/svg>/.exec(html);
  expect(match, "통신의 그림이 없다").not.toBeNull();
  return match![0];
}

/** marker 를 가진 요소의 여는 태그부터 짝인 닫는 태그까지(같은 이름의 태그를 센다). */
function elementFragment(html: string, marker: string): string {
  const at = html.indexOf(marker);
  expect(at, `${marker} 가 없다`).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<", at);
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))![1];
  let depth = 0;
  for (const match of html.slice(start).matchAll(new RegExp(`<${tag}[\\s>]|</${tag}>`, "g"))) {
    depth += match[0] === `</${tag}>` ? -1 : 1;
    if (depth === 0) return html.slice(start, start + match.index + match[0].length);
  }
  throw new Error(`${marker} 의 닫는 태그가 없다`);
}

function openingTag(html: string, marker: string): Record<string, string> {
  const at = html.indexOf(marker);
  expect(at, `${marker} 가 없다`).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<", at);
  return attributesOf(html.slice(start, html.indexOf(">", at) + 1));
}

/** 칩 하나의 감시의 칸들 — 갈래 → [글자, 결]. 자원뿐이면 gap 에 그 글. */
function marksOf(svg: string, name: string, server: string): { facets: Record<string, [string, string]>; gap: string | null } {
  const chip = elementFragment(svg, `data-watch-key="chip:${server}/${name}"`);
  const facets = Object.fromEntries([...chip.matchAll(/<g data-watch-facet="([a-z]+)" data-watch-tone="([a-z]+)">([\s\S]*?)<\/g>/g)]
    .map((match) => [match[1], [textOf(match[3]), match[2]] as [string, string]]));
  const gap = /<g data-watch-gap="">([\s\S]*?)<\/g>/.exec(chip);
  return { facets, gap: gap === null ? null : textOf(gap[1]) };
}

/** 패널의 절마다 줄들 — 절 제목 → (줄 이름 → "이름 값"). 같은 이름의 줄(CPU · 메모리)이 절마다 있다. */
function panelRows(panel: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  for (const section of panel.matchAll(/<h4[^>]*>([^<]*)<\/h4>\s*<dl[^>]*>([\s\S]*?)<\/dl>/g)) {
    sections[decode(section[1])] = Object.fromEntries([...section[2].matchAll(/<div[^>]*data-watch-row="([^"]+)"[^>]*>([\s\S]*?)<\/div>/g)].map((match) => [decode(match[1]), textOf(match[2])]));
  }
  return sections;
}

describe("칩에 감시의 갈래를 표시한다", () => {
  it("칩에 감시의 갈래를 표시한다 - 렌더에서 칩마다 칸 넷 · 글자가 색 없이도 갈린다 · 읽히는 이름에 갈래의 글", async () => {
    const svg = svgOf(await render(await productionWatchView()));
    const chipTags = [...svg.matchAll(/<g [^>]*data-container="[^"]*"[^>]*>/g)].map((match) => attributesOf(match[0]));
    expect(chipTags).toHaveLength(31);
    const glyphs = (name: string, server: string) => {
      const { facets, gap } = marksOf(svg, name, server);
      return gap === null ? ["resource", "log", "traffic", "health"].map((facet) => facets[facet]?.[0]).join("") : `${facets.resource?.[0]}|${gap}`;
    };
    // 자원 · 로그 · 통신 · 헬스의 차례로 글자 하나씩
    expect(glyphs("backend-app-blue", "ci-agent-158")).toBe("✓✓–직");
    expect(glyphs("backend-app-green", "ci-agent-158")).toBe("✓활–활");
    expect(glyphs("backend-es", "ci-agent-158")).toBe("✓––간");
    expect(glyphs("backend-nginx", "ci-agent-158")).toBe("✓–✓간");
    expect(glyphs("llm-nginx", "ci-agent-164")).toBe("✓–✕간");
    expect(glyphs("ci-cd-agent", "ci-agent-164")).toBe("✓✓✕직");
    expect(glyphs("alert-nginx", "ci-agent-9")).toBe("✓–✓–");
    expect(glyphs("backend-redis-aof-rewrite", "ci-agent-158")).toBe("✓|자원뿐");
    // 칸의 결(색의 이름)이 아니라 글자로 갈린다 — 같은 결의 칸도 글자가 다르다
    const backend = marksOf(svg, "backend-app-blue", "ci-agent-158").facets;
    expect(backend.resource[1]).toBe(backend.health[1]);
    expect(backend.resource[0]).not.toBe(backend.health[0]);
    // 읽히는 이름: 컨테이너 · 상태 · 갈래 넷의 글
    const label = openingTag(svg, 'data-watch-key="chip:ci-agent-164/llm-nginx"')["aria-label"];
    expect(label).toContain("llm-nginx");
    expect(label).toContain("실행 중");
    expect(label).toContain("자원 지표 들어옴");
    expect(label).toContain("로그를 보내지 않는");
    expect(label).toContain("통신 접속 기록을 읽지 못함");
    expect(label).toContain("헬스 감시 간접");
    // 범례 한 줄
    expect(await render(await productionWatchView())).toContain("칩 오른쪽의 네 칸");
  });

  it("헬스 감시를 직접 간접 없음으로 가른다 - 렌더: 장애인 감시가 걸린 칩의 헬스 칸만 문제의 결 · 글자", async () => {
    const svg = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { "backend-deps": "components DOWN" } })) })));
    expect(marksOf(svg, "backend-app-blue", "ci-agent-158").facets.health).toEqual(["✕", "problem"]);
    expect(marksOf(svg, "backend-postgres", "ci-agent-158").facets.health).toEqual(["✕", "problem"]);
    expect(marksOf(svg, "front-app-blue", "ci-agent-9").facets.health).toEqual(["직", "ok"]);
    expect(openingTag(svg, 'data-watch-key="chip:ci-agent-158/backend-app-blue"')["aria-label"]).toContain("헬스 감시 직접 · 장애");
  });
});

describe("무소식 감시 대상이 아닌 서비스의 조용함은 문제로 그리지 않는다", () => {
  it("무소식 감시 대상이 아닌 서비스의 조용함은 문제로 그리지 않는다 - 렌더: 통계에 없는 admin 의 로그 칸은 중립의 글자 · 범례에 그 글자(대조: 대상인 front 는 문제)", async () => {
    const stats = () => envelope({ counts: [{ hour: "2026-11-25T03:00:00Z", service: "backend", level: "info", count: 1 }], from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z" });
    const services = productionLogSilentServices().map((line) => (line.service === "front" ? { ...line, last_received_at: "2026-11-25T01:10:00.000Z" } : line));
    const html = await render(await productionWatchView({ logs: stats, rules: () => envelope(observeWatchRulesData({ services })) }));
    const svg = svgOf(html);
    expect(marksOf(svg, "admin-app-blue", "ci-agent-9").facets.log).toEqual(["조", "neutral"]);
    expect(marksOf(svg, "ci-cd-master", "ci-agent-9").facets.log).toEqual(["조", "neutral"]);
    expect(marksOf(svg, "front-app-blue", "ci-agent-9").facets.log).toEqual(["✕", "problem"]);
    expect(html).toContain("조 조용함(무소식 감시 대상 아님)");
  });
});

describe("표에 없는 감시는 따로 보인다", () => {
  it("표에 없는 감시는 따로 보인다 - 그림 밖의 글에 이름과 상태로(대조: 운영의 13 이면 그 글이 없다)", async () => {
    const extra = [{ name: "edge-tls", status: "DOWN", down_since: "2026-11-25T04:00:00Z", reason: "expired" }];
    const html = await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ extra })) }));
    const list = elementFragment(html, "data-unmatched-monitors");
    expect(textOf(list)).toContain("컨테이너와 잇지 못한 감시");
    expect(textOf(elementFragment(list, 'data-unmatched-monitor="edge-tls"'))).toMatch(/^edge-tls — 장애 · /);
    expect([...list.matchAll(/data-unmatched-monitor="([^"]+)"/g)].map((match) => match[1])).toEqual(["edge-tls"]);
    expect(await render(await productionWatchView())).not.toContain("data-unmatched-monitors");
  });
});

describe("자원 지표만 있는 컨테이너를 표시한다", () => {
  it("자원 지표만 있는 컨테이너를 표시한다 - 렌더: 칩 셋만 자원뿐 · 헬스 감시 목록을 받지 못하면 하나도 없다", async () => {
    const onlyResource = (svg: string) => [...svg.matchAll(/<g [^>]*data-container="([^"]+)"[^>]*data-watch-only-resource="true"[^>]*>/g)].map((match) => match[1]).sort();
    const svg = svgOf(await render(await productionWatchView()));
    expect(onlyResource(svg)).toEqual(["alert-app-blue", "alert-app-green", "backend-redis-aof-rewrite"]);
    expect(svg.match(/>자원뿐</g) ?? []).toHaveLength(3);
    expect(openingTag(svg, 'data-watch-key="chip:ci-agent-9/alert-app-green"')["aria-label"]).toContain("감시 빈틈(자원 지표뿐)");
    const failed = svgOf(await render(await productionWatchView({ monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503) })));
    expect(onlyResource(failed)).toEqual([]);
    expect(failed).not.toContain(">자원뿐<");
  });
});

describe("누르면 그 컨테이너의 감시를 자세히 보인다", () => {
  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 열린 패널: 읽히는 영역 · 제목 · 닫기 단추 · 칩의 aria-expanded · 줄들 · 링크", async () => {
    const view = await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { backend: "connect http://10.20.30.40:8080 refused" } })) });
    const html = await render(view, { kind: "chip", server: "ci-agent-158", name: "backend-app-blue" });
    const panel = elementFragment(html, "data-watch-panel");
    const panelTag = openingTag(html, "data-watch-panel");
    expect(panelTag.role).toBe("region");
    const heading = openingTag(panel, `id="${panelTag["aria-labelledby"]}"`);
    expect(heading.id).toBe(panelTag["aria-labelledby"]);
    expect(textOf(elementFragment(panel, `id="${panelTag["aria-labelledby"]}"`))).toBe("backend-app-blue · 서버 158");
    expect(panel).toMatch(/<button type="button"[^>]*>닫기<\/button>/);
    const chip = openingTag(svgOf(html), 'data-watch-key="chip:ci-agent-158/backend-app-blue"');
    expect(chip["aria-expanded"]).toBe("true");
    expect(chip["aria-controls"]).toBe(panelTag.id);
    expect(openingTag(svgOf(html), 'data-watch-key="chip:ci-agent-158/backend-es"')["aria-expanded"]).toBe("false");
    const sections = panelRows(panel);
    expect(Object.keys(sections)).toEqual(["지금", "자원 규칙(이 컨테이너)", "자원 규칙(서버 158)", "로그", "통신", "헬스 감시", "의존 헬스"]);
    // 의존 연결을 아직 받지 않은 그림 — 의존 헬스는 연결됨으로 보이지 않는다
    expect(Object.values(sections["의존 헬스"])).toEqual(["의존 연결 아직 확인하지 않음"]);
    expect(sections["지금"]["CPU"]).toBe("CPU 3.5%");
    expect(sections["지금"]["재시작 수"]).toBe("재시작 수 2회");
    expect(sections["지금"]["측정 시각"]).toBe("측정 시각 2026-11-25 13:09:45");
    expect(sections["자원 규칙(서버 158)"]["메모리"]).toMatch(/77%/);
    expect(sections["자원 규칙(서버 158)"]["CPU"]).toMatch(/88%/);
    expect(sections["로그"]["서비스 이름"]).toBe("서비스 이름 backend");
    expect(sections["헬스 감시"]["backend"]).toMatch(/직접 · 장애 · 2026-11-25 12:50:00부터 · 까닭: connect \(주소\) refused/);
    expect(panel).not.toMatch(IPV4);
    expect([...panel.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((match) => `${match[2]} ${decode(match[1])}`)).toEqual([
      "자원 화면 /resources?range=1h&server=ci-agent-158&container=backend-app", "로그 화면 /logs?service=backend", "문제 화면 /incidents",
    ]);
    // 대조: 고른 것이 없으면 패널이 없고 칩은 aria-expanded=false
    const closed = await render(view);
    expect(closed).not.toContain("data-watch-panel");
    expect(openingTag(svgOf(closed), 'data-watch-key="chip:ci-agent-158/backend-app-blue"')["aria-expanded"]).toBe("false");
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 묶음을 누른 경우 · 간접뿐인 컨테이너 · 빈틈인 컨테이너의 패널", async () => {
    const view = await productionWatchView();
    const group = elementFragment(await render(view, { kind: "group", server: "ci-agent-158", groupKey: "ci-agent-158/backend" }), "data-watch-panel");
    expect(textOf(group)).toMatch(/^backend · 서버 158/);
    expect(textOf(group)).toContain("backend-redis-aof-rewrite");
    const postgres = elementFragment(await render(view, { kind: "chip", server: "ci-agent-158", name: "backend-postgres" }), "data-watch-panel");
    expect(textOf(postgres)).toContain("backend-deps 간접 · 정상");
    const gap = elementFragment(await render(view, { kind: "chip", server: "ci-agent-158", name: "backend-redis-aof-rewrite" }), "data-watch-panel");
    expect(textOf(gap)).toContain("감시 빈틈");
    expect(textOf(gap)).toContain("이 컨테이너를 보는 헬스 감시가 없다");
  });

  it("누르면 그 컨테이너의 감시를 자세히 보인다 - 판정이 보류면 그림 밖에 보류의 글 · 패널에 판정 보류(대조: 판정 중이면 그 글이 없다)", async () => {
    const services = productionLogSilentServices().map((line) => (line.service === "backend" ? { ...line, firing: true, since: "2026-11-25T03:30:00.000Z" } : line));
    const held = await render(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ judging: false, services })) }), { kind: "chip", server: "ci-agent-158", name: "backend-app-blue" });
    expect(held).toContain("로그 무소식 감시의 판정이 보류 중입니다");
    expect(textOf(elementFragment(held, "data-watch-panel"))).toContain("판정 보류 · 마지막 판정 2026-11-25 13:09:50");
    expect(textOf(elementFragment(held, "data-watch-panel"))).not.toContain("발화 중 ·");
    const judging = await render(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ services })) }), { kind: "chip", server: "ci-agent-158", name: "backend-app-blue" });
    expect(judging).not.toContain("판정이 보류 중입니다");
    expect(textOf(elementFragment(judging, "data-watch-panel"))).toContain("발화 중 · 2026-11-25 12:30:00부터");
  });
});

describe("무소식 감시가 꺼져 있으면 판정 보류를 알리지 않는다", () => {
  it("무소식 감시가 꺼져 있으면 판정 보류를 알리지 않는다 - 대상이 없고 전체 감시도 없으면 보류의 글이 없다(대조: 전체 감시만 있어도 · 서비스만 있어도 알린다)", async () => {
    const off = await render(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ judging: false, lastJudgedAt: null, services: [], all: null })) }));
    expect(off).not.toContain("판정이 보류 중입니다");
    const allOnly = await render(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ judging: false, services: [] })) }));
    expect(allOnly).toContain("판정이 보류 중입니다");
    const servicesOnly = await render(await productionWatchView({ rules: () => envelope(observeWatchRulesData({ judging: false, all: null })) }));
    expect(servicesOnly).toContain("판정이 보류 중입니다");
  });
});

describe("전체 무소식 감시가 발화 중이면 조용한 서비스를 가리지 않는다", () => {
  it("전체 무소식 감시가 발화 중이면 조용한 서비스를 가리지 않는다 - 렌더: 그림 밖에 발화의 글 · 조용한 admin 의 로그 칸은 문제(대조: 발화 아님이면 글이 없고 조용함)", async () => {
    const stats = () => envelope({ counts: [{ hour: "2026-11-25T03:00:00Z", service: "backend", level: "info", count: 1 }], from: "2026-11-24T04:10:05Z", to: "2026-11-25T04:10:05Z" });
    const all = { threshold_ms: 900_000, firing: true, since: "2026-11-25T03:50:00.000Z", last_received_at: "2026-11-25T03:35:00.000Z" };
    const firing = await render(await productionWatchView({ logs: stats, rules: () => envelope(observeWatchRulesData({ all })) }));
    expect(firing).toContain("전체 로그 무소식 감시가 발화 중입니다 — 2026-11-25 12:50:00.000부터");
    expect(marksOf(svgOf(firing), "admin-app-blue", "ci-agent-9").facets.log).toEqual(["✕", "problem"]);
    const held = await render(await productionWatchView({ logs: stats, rules: () => envelope(observeWatchRulesData({ judging: false, all })) }));
    expect(held).not.toContain("전체 로그 무소식 감시가 발화 중입니다");
    const quiet = await render(await productionWatchView({ logs: stats }));
    expect(quiet).not.toContain("전체 로그 무소식 감시가 발화 중입니다");
    expect(marksOf(svgOf(quiet), "admin-app-blue", "ci-agent-9").facets.log).toEqual(["조", "neutral"]);
  });
});

describe("범례의 … 는 오래됨과 밀림을 함께 말한다", () => {
  it("범례의 … 는 오래됨과 밀림을 함께 말한다 - 자원 지표의 오래됨 · 통신 수집의 밀림이 같은 글자", async () => {
    const html = await render(await productionWatchView());
    expect(html).toContain("… 오래됨 · 밀림 · ? 받지 못함");
  });
});

describe("받지 못한 값은 받지 못함으로 보인다", () => {
  it("받지 못한 값은 받지 못함으로 보인다 - /monitors 실패 → 헬스 칸이 받지 못함 · /logs/stats 실패 → 로그 칸이 받지 못함 · 그 까닭의 글", async () => {
    const failed = () => jsonBody({ success: false, error: { code: "unavailable" } }, 503);
    const html = await render(await productionWatchView({ monitors: failed, logs: failed }));
    const svg = svgOf(html);
    expect(marksOf(svg, "backend-app-blue", "ci-agent-158").facets.health).toEqual(["?", "unknown"]);
    expect(marksOf(svg, "backend-es", "ci-agent-158").facets.health).toEqual(["?", "unknown"]);
    expect(marksOf(svg, "admin-app-blue", "ci-agent-9").facets.log).toEqual(["?", "unknown"]);
    // 무소식 감시의 대상은 규칙 조회의 마지막 수신으로(통계를 받지 못해도)
    expect(marksOf(svg, "backend-app-blue", "ci-agent-158").facets.log).toEqual(["✓", "ok"]);
    expect(textOf(elementFragment(html, 'data-watch-source-failure="헬스 감시(알림 서버)"'))).toContain("받지 못함(서버 일시 장애 · HTTP 503)");
    expect(textOf(elementFragment(html, 'data-watch-source-failure="로그의 시 단위 통계(관측 서버)"'))).toContain("받지 못함");
    expect(html).not.toContain('data-watch-source-failure="감시 규칙(관측 서버)"');
    // 대조: 받았으면 같은 칸이 정상의 글자
    const svgOk = svgOf(await render(await productionWatchView()));
    expect(marksOf(svgOk, "backend-app-blue", "ci-agent-158").facets.health).toEqual(["직", "ok"]);
    expect(marksOf(svgOk, "admin-app-blue", "ci-agent-9").facets.log).toEqual(["✓", "ok"]);
  });
});

describe("규칙 조회가 없어도 자세히 보기는 뜬다", () => {
  it("규칙 조회가 없어도 자세히 보기는 뜬다 - /watch/rules 404 → 패널 · 지도 · 칩이 그려지고 수치 칸은 받지 못함", async () => {
    const html = await render(await productionWatchView({ rules: () => jsonBody({ success: false, error: { code: "not_found" } }, 404) }), { kind: "chip", server: "ci-agent-158", name: "backend-app-blue" });
    expect([...svgOf(html).matchAll(/data-container="/g)]).toHaveLength(31);
    const panel = elementFragment(html, "data-watch-panel");
    const sections = panelRows(panel);
    expect(sections["자원 규칙(서버 158)"]["메모리"]).toMatch(/^메모리 수치 받지 못함\(그 조회가 없는 판 — HTTP 404\) — 발화 아님$/);
    expect(sections["자원 규칙(이 컨테이너)"]["재시작"]).toMatch(/^재시작 수치 받지 못함/);
    expect(sections["지금"]["CPU"]).toBe("CPU 3.5%");
    expect(textOf(elementFragment(html, 'data-watch-source-failure="감시 규칙(관측 서버)"'))).toContain("HTTP 404");
  });
});

describe("서버 상자에 서버 규칙의 발화를 보인다", () => {
  it("서버 상자에 서버 규칙의 발화를 보인다 - 그 서버의 상자에만 · 심각도와 함께 · 재시작은 상자가 아니라 칩에(대조: 발화가 없으면 줄이 없다)", async () => {
    const firing = [
      { server: "ci-agent-158", rule: "disk_critical", target: null, severity: "critical", since: "2026-11-25T03:40:00.000Z" },
      { server: "ci-agent-158", rule: "restarts", target: "backend-app-blue", severity: "warning", since: "2026-11-25T03:55:00.000Z" },
    ];
    const svg = svgOf(await render(await productionWatchView({}, productionWatchContainers({ firing }))));
    const notes = [...svg.matchAll(/<text [^>]*data-server-note="rule_firing"[^>]*>([^<]*)<\/text>/g)].map((match) => decode(match[1]));
    expect(notes).toEqual(["규칙 발화: 디스크(위험)(critical)"]);
    expect(elementFragment(svg, 'data-server-box="ci-agent-158"')).toContain('data-server-note="rule_firing"');
    expect(elementFragment(svg, 'data-server-box="ci-agent-9"')).not.toContain('data-server-note="rule_firing"');
    expect(openingTag(svg, 'data-server-box="ci-agent-158"')["aria-label"]).toContain("디스크(위험)(critical)");
    expect(notes.join(" ")).not.toContain("재시작");
    expect(marksOf(svg, "backend-app-blue", "ci-agent-158").facets.resource).toEqual(["!", "problem"]);
    expect(marksOf(svg, "backend-nginx", "ci-agent-158").facets.resource).toEqual(["✓", "ok"]);
    const quiet = svgOf(await render(await productionWatchView()));
    expect(quiet).not.toContain('data-server-note="rule_firing"');
  });
});

describe("칩은 키보드로 열고 닫는다", () => {
  it("칩은 키보드로 열고 닫는다 - 칩 · 묶음의 머리는 읽히는 단추(role · tabIndex · 이름) · svg 는 숨기지 않고 선 · 장식의 묶음만 숨긴다", async () => {
    const svg = svgOf(await render(await productionWatchView()));
    const svgTag = attributesOf(/^<svg[^>]*>/.exec(svg)![0]);
    expect(svgTag["aria-hidden"]).toBeUndefined();
    expect(svgTag["aria-label"]).toMatch(/\S/);
    const buttons = [...svg.matchAll(/<g [^>]*data-watch-key="([^"]+)"[^>]*>/g)].map((match) => attributesOf(match[0]));
    const chips = buttons.filter((tag) => tag["data-watch-key"].startsWith("chip:"));
    const groups = buttons.filter((tag) => tag["data-watch-key"].startsWith("group:"));
    expect(chips).toHaveLength(31);
    expect(groups.length).toBeGreaterThan(0);
    for (const tag of buttons) {
      expect(tag.role, tag["data-watch-key"]).toBe("button");
      expect(tag.tabindex, tag["data-watch-key"]).toBe("0");
      expect(tag["aria-label"], tag["data-watch-key"]).toMatch(/\S/);
      expect(tag["aria-hidden"], tag["data-watch-key"]).toBeUndefined();
    }
    for (const tag of chips) expect(tag["aria-label"]).toContain(tag["data-container"]);
    // 선 · 선 위의 글 · 상자 밖 마디는 aria-hidden 묶음 안에 · 그 묶음에는 단추가 없다
    const hidden = elementFragment(svg, '<g aria-hidden="true"><g data-outside-node=');
    expect(hidden).toContain("data-edge=");
    expect(hidden).not.toContain('role="button"');
    const edgesOutsideHidden = svg.replace(hidden, "").match(/data-edge="/g) ?? [];
    expect(edgesOutsideHidden).toHaveLength(0);
    // 칩 · 묶음의 단추는 숨긴 묶음의 조상 아래에 있지 않다
    for (const marker of ['data-watch-key="chip:ci-agent-158/backend-app-blue"', 'data-watch-key="group:']) {
      const at = svg.indexOf(marker);
      const before = svg.slice(0, at);
      const openHidden = (before.match(/<g aria-hidden="true">/g) ?? []).length;
      expect(openHidden, marker).toBe(0);
    }
  });

  it("칩은 키보드로 열고 닫는다 - Enter · Space 로 그 칩 · 묶음을 고르고 다른 키는 아무것도 하지 않는다 · Esc · 닫기로 고름을 비운다", async () => {
    const view = await productionWatchView();
    await render(view);
    const handlerOf = (key: string) => {
      const entry = panelSwitch.captured.find((captured) => captured.props["data-watch-key"] === key);
      expect(entry, key).toBeDefined();
      return entry!.props as { onKeyDown: (event: unknown) => void; onClick: () => void };
    };
    const press = (handlers: { onKeyDown: (event: unknown) => void }, key: string) => {
      const preventDefault = vi.fn();
      panelSwitch.setterCalls.length = 0;
      handlers.onKeyDown({ key, preventDefault });
      return { prevented: preventDefault.mock.calls.length, selected: panelSwitch.setterCalls.filter((call) => call.initial === null).map((call) => call.value) };
    };
    const chip = handlerOf("chip:ci-agent-158/backend-app-blue");
    expect(press(chip, "Enter")).toEqual({ prevented: 1, selected: [{ kind: "chip", server: "ci-agent-158", name: "backend-app-blue" }] });
    expect(press(chip, " ")).toEqual({ prevented: 1, selected: [{ kind: "chip", server: "ci-agent-158", name: "backend-app-blue" }] });
    expect(press(chip, "a")).toEqual({ prevented: 0, selected: [] });
    expect(press(chip, "Tab")).toEqual({ prevented: 0, selected: [] });
    const group = handlerOf(panelSwitch.captured.map((captured) => captured.props["data-watch-key"]).find((key) => typeof key === "string" && key === "group:ci-agent-158/backend") as string);
    expect(press(group, "Enter").selected).toEqual([{ kind: "group", server: "ci-agent-158", groupKey: "ci-agent-158/backend" }]);
    // 누름(click)도 같은 고름
    panelSwitch.setterCalls.length = 0;
    chip.onClick();
    expect(panelSwitch.setterCalls.filter((call) => call.initial === null).map((call) => call.value)).toEqual([{ kind: "chip", server: "ci-agent-158", name: "backend-app-blue" }]);

    // 열린 상태 — 그림 둘레의 Esc 와 닫기 단추가 고름을 비운다
    panelSwitch.captured.length = 0;
    await render(view, { kind: "chip", server: "ci-agent-158", name: "backend-app-blue" });
    const keyHandlers = panelSwitch.captured.filter((captured) => captured.type === "div" && typeof captured.props.onKeyDown === "function");
    expect(keyHandlers).toHaveLength(1);
    const around = keyHandlers[0].props as { onKeyDown: (event: unknown) => void };
    expect(press(around, "Escape")).toEqual({ prevented: 1, selected: [null] });
    expect(press(around, "Enter")).toEqual({ prevented: 0, selected: [] });
    // 대조: 닫힌 상태의 Esc 는 아무것도 하지 않는다
    panelSwitch.captured.length = 0;
    await render(view);
    const closedAround = panelSwitch.captured.find((captured) => captured.type === "div" && typeof captured.props.onKeyDown === "function")!.props as { onKeyDown: (event: unknown) => void };
    expect(press(closedAround, "Escape")).toEqual({ prevented: 0, selected: [] });
  });
});
