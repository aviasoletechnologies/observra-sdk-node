import { afterEach, expect, it } from "vitest";
import { ChatOpenAI } from "@langchain/openai";
import { configure, shutdown, instrument } from "../src/index.js";

const GATEWAY_URL = "http://localhost:8787";

it("LangChain falls back to its configured provider URL when the gateway cannot connect", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; headers: Headers }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/__observability/")) return Response.json({ rules: [] });

    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.startsWith(`${GATEWAY_URL}/groq/`)) {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    }
    return Response.json({
      id: "chatcmpl-fallback",
      object: "chat.completion",
      created: 1,
      model: "llama-3.3-70b-versatile",
      choices: [{ index: 0, message: { role: "assistant", content: "fallback worked" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    });
  }) as typeof fetch;

  try {
    configure({ gatewayUrl: GATEWAY_URL, gatewayKey: "obs_test", insecure: true });
    await instrument();
    const llm = new ChatOpenAI({
      apiKey: "provider_secret",
      model: "llama-3.3-70b-versatile",
      configuration: { baseURL: "https://api.groq.com/openai/v1" },
    });

    const result = await llm.invoke("Say hello");

    expect(result.content).toBe("fallback worked");
    expect(calls.map((call) => call.url)).toEqual([
      `${GATEWAY_URL}/groq/openai/v1/chat/completions`,
      "https://api.groq.com/openai/v1/chat/completions",
    ]);
    expect(calls[1].headers.get("authorization")).toBe("Bearer provider_secret");
    expect(calls[1].headers.has("X-Gateway-Key")).toBe(false);
    expect(calls[1].headers.has("X-Provider-Key")).toBe(false);
  } finally {
    await shutdown();
    globalThis.fetch = originalFetch;
  }
});

afterEach(async () => {
  await shutdown();
});
