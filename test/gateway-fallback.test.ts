import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure } from "../src/config.js";
import { instrumentFetch } from "../src/instrumentation/fetch.js";
import { GatewayError, GatewayTransport } from "../src/providers/base.js";

const GATEWAY_URL = "http://localhost:8787";

function connectError(code: string): TypeError {
  return Object.assign(new TypeError("fetch failed"), { cause: { code } });
}

describe("gateway connection fallback", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("wrapper transport retries a pre-connect failure directly with provider auth", async () => {
    configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
    const calls: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });
      if (url === `${GATEWAY_URL}/openai/v1/chat/completions`) throw connectError("ECONNREFUSED");
      return Response.json({ choices: [] });
    }) as typeof fetch;

    const transport = new GatewayTransport("openai", "provider_secret");
    await expect(transport.post("/v1/chat/completions", { model: "gpt-test", messages: [] })).resolves.toEqual({
      choices: [],
    });

    const providerCalls = calls.filter((call) => !call.url.includes("/__observability/"));
    expect(providerCalls.map((call) => call.url)).toEqual([
      `${GATEWAY_URL}/openai/v1/chat/completions`,
      "https://api.openai.com/v1/chat/completions",
    ]);
    expect(providerCalls[0].headers.get("X-Gateway-Key")).toBe("obs_test");
    expect(providerCalls[1].headers.get("authorization")).toBe("Bearer provider_secret");
    expect(providerCalls[1].headers.has("X-Gateway-Key")).toBe(false);
    expect(providerCalls[1].headers.has("X-Provider-Key")).toBe(false);

    await transport.post("/v1/chat/completions", { model: "gpt-test", messages: [] });
    expect(calls.filter((call) => call.url === `${GATEWAY_URL}/openai/v1/chat/completions`)).toHaveLength(1);
    expect(calls.filter((call) => call.url === "https://api.openai.com/v1/chat/completions")).toHaveLength(2);
    expect(console.warn).toHaveBeenCalledWith(
      "[Observra] Gateway connection failed before delivery (%s). Retrying this request directly with provider %s.",
      "ECONNREFUSED",
      "openai",
    );
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("wrapper clients fall back for every built-in provider with a known direct endpoint", async () => {
    const providers = [
      ["openai", "https://api.openai.com", "/v1/chat/completions"],
      ["anthropic", "https://api.anthropic.com", "/v1/messages"],
      ["groq", "https://api.groq.com", "/openai/v1/chat/completions"],
      ["cerebras", "https://api.cerebras.ai", "/v1/chat/completions"],
      ["gemini", "https://generativelanguage.googleapis.com", "/v1beta/models/test:generateContent"],
      ["together", "https://api.together.xyz", "/v1/chat/completions"],
      ["fireworks", "https://api.fireworks.ai/inference", "/v1/chat/completions"],
      ["deepseek", "https://api.deepseek.com", "/v1/chat/completions"],
      ["xai", "https://api.x.ai", "/v1/chat/completions"],
      ["mistral", "https://api.mistral.ai", "/v1/chat/completions"],
      ["huggingface", "https://router.huggingface.co", "/v1/chat/completions"],
      ["openrouter", "https://openrouter.ai", "/api/v1/chat/completions"],
      ["tokenrouter", "https://api.tokenrouter.com", "/v1/chat/completions"],
      ["ollama", "https://ollama.com", "/api/chat"],
      ["nim", "https://integrate.api.nvidia.com", "/v1/chat/completions"],
    ] as const;

    for (const [provider, origin, path] of providers) {
      configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
      const calls: Array<{ url: string; headers: Headers }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/__observability/")) return Response.json({ rules: [] });
        calls.push({ url, headers: new Headers(init?.headers) });
        if (url === `${GATEWAY_URL}/${provider}${path}`) throw connectError("ECONNREFUSED");
        return Response.json({ choices: [] });
      }) as typeof fetch;

      const transport = new GatewayTransport(provider, "provider_secret");
      await transport.post(path, { model: "test", messages: [] });

      expect(calls.map((call) => call.url), provider).toEqual([
        `${GATEWAY_URL}/${provider}${path}`,
        `${origin}${path}`,
      ]);
      expect(calls[1].headers.has("X-Gateway-Key"), provider).toBe(false);
      expect(calls[1].headers.has("X-Provider-Key"), provider).toBe(false);
    }
  });

  it("does not retry ambiguous failures or provider HTTP errors", async () => {
    configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes("/__observability/")) return Response.json({ rules: [] });
      throw connectError("UND_ERR_HEADERS_TIMEOUT");
    }) as typeof fetch;
    const transport = new GatewayTransport("openai", "provider_secret");
    await expect(transport.post("/v1/chat/completions", { model: "gpt-test", messages: [] })).rejects.toThrow(
      "fetch failed",
    );
    expect(calls.filter((url) => !url.includes("/__observability/"))).toHaveLength(1);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes("/__observability/")) return Response.json({ rules: [] });
      return Response.json({ error: { message: "provider unavailable" } }, { status: 503 });
    }) as typeof fetch;
    await expect(transport.post("/v1/chat/completions", { model: "gpt-test", messages: [] })).rejects.toBeInstanceOf(
      GatewayError,
    );
    expect(calls.filter((url) => !url.includes("/__observability/"))).toHaveLength(2);
  });

  it("falls back after a TLS handshake alert before the gateway request is delivered", async () => {
    configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/__observability/")) return Response.json({ rules: [] });
      calls.push(url);
      if (url.startsWith(GATEWAY_URL)) {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: { code: "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR" },
        });
      }
      return Response.json({ choices: [] });
    }) as typeof fetch;

    const transport = new GatewayTransport("gemini", "provider_secret");
    await expect(
      transport.post("/v1beta/models/test:generateContent", { contents: "hello" }),
    ).resolves.toEqual({ choices: [] });

    expect(calls).toEqual([
      `${GATEWAY_URL}/gemini/v1beta/models/test:generateContent`,
      "https://generativelanguage.googleapis.com/v1beta/models/test:generateContent",
    ]);
    expect(console.warn).toHaveBeenCalledWith(
      "[Observra] Gateway connection failed before delivery (%s). Retrying this request directly with provider %s.",
      "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
      "gemini",
    );
  });

  it("native provider fetch falls back for every mapped provider origin", async () => {
    configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
    const calls: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });
      if (calls.length === 1) throw connectError("UND_ERR_CONNECT_TIMEOUT");
      return Response.json({ choices: [] });
    }) as typeof fetch;
    instrumentFetch();

    const providers = [
      ["openai", "https://api.openai.com", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["anthropic", "https://api.anthropic.com", "/v1/messages", { "x-api-key": "secret" }],
      ["groq", "https://api.groq.com", "/openai/v1/chat/completions", { authorization: "Bearer secret" }],
      ["cerebras", "https://api.cerebras.ai", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["gemini", "https://generativelanguage.googleapis.com", "/v1beta/models/test:generateContent", { "x-goog-api-key": "secret" }],
      ["together", "https://api.together.xyz", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["fireworks", "https://api.fireworks.ai/inference", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["deepseek", "https://api.deepseek.com", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["xai", "https://api.x.ai", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["mistral", "https://api.mistral.ai", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["cohere", "https://api.cohere.com", "/v2/chat", { authorization: "Bearer secret" }],
      ["huggingface", "https://router.huggingface.co", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["openrouter", "https://openrouter.ai", "/api/v1/chat/completions", { authorization: "Bearer secret" }],
      ["tokenrouter", "https://api.tokenrouter.com", "/v1/chat/completions", { authorization: "Bearer secret" }],
      ["ollama", "https://ollama.com", "/api/chat", {}],
      ["nim", "https://integrate.api.nvidia.com", "/v1/chat/completions", { authorization: "Bearer secret" }],
    ] as const;

    for (const [provider, origin, path, authHeaders] of providers) {
      calls.length = 0;
      const url = `${origin}${path}`;
      const headers = { ...authHeaders, "content-type": "application/json" };
      await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "test", messages: [] }),
      });

      const providerCalls = calls.filter((call) => !call.url.includes("/__observability/"));
      expect(providerCalls.map((call) => call.url), provider).toEqual([
        `${GATEWAY_URL}/${provider}${path}`,
        url,
      ]);
      expect(providerCalls[1].headers.has("X-Gateway-Key"), provider).toBe(false);
      expect(providerCalls[1].headers.has("X-Provider-Key"), provider).toBe(false);
      for (const [name, value] of Object.entries(authHeaders)) {
        expect(providerCalls[1].headers.get(name), `${provider} ${name}`).toBe(value);
      }
    }
  });
});
