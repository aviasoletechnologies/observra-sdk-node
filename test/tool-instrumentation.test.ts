import { describe, expect, it } from "vitest";
import { configure } from "../src/config.js";
import { instrumentMcp } from "../src/instrumentation/mcp.js";
import { instrumentGoogleAdk } from "../src/instrumentation/googleAdk.js";
import { instrumentMistralMcp } from "../src/instrumentation/mistral.js";
import { traceTool } from "../src/tracing/tool.js";
import { traceparentFromContext } from "../src/tracing/context.js";

describe("tool instrumentation", () => {
  it("traces custom tool callbacks without changing their result", async () => {
    configure({ gatewayUrl: "http://localhost:8787", gatewayKey: "obs_test", insecure: true });
    let traceparent: string | undefined;
    await expect(
      traceTool("weather", { city: "Mumbai" }, async () => {
        traceparent = traceparentFromContext();
        return "31C";
      }),
    ).resolves.toBe("31C");
    expect(traceparent).toBeTruthy();
  });

  it("patches official MCP Client.callTool once", async () => {
    await instrumentMcp();
    const { Client } = await import("@modelcontextprotocol/sdk/client");
    const { ExperimentalClientTasks } = await import("@modelcontextprotocol/sdk/experimental/tasks/client");
    expect((ExperimentalClientTasks.prototype.callToolStream as { __observraMcpPatched?: boolean }).__observraMcpPatched).toBe(true);
    const client = Object.create(Client.prototype) as {
      callTool: (params: { name: string; arguments: Record<string, unknown> }) => Promise<{ isError: boolean }>;
      isToolTaskRequired: () => boolean;
      request: () => Promise<{ isError: boolean }>;
      getToolOutputValidator: () => undefined;
    };
    client.isToolTaskRequired = () => false;
    client.request = async () => ({ isError: false });
    client.getToolOutputValidator = () => undefined;
    await expect(client.callTool({ name: "weather", arguments: { city: "Mumbai" } })).resolves.toEqual({ isError: false });
  });

  it("traces MCP task-stream tools through stream completion", async () => {
    const { ExperimentalClientTasks } = await import("@modelcontextprotocol/sdk/experimental/tasks/client");
    const tasks = new ExperimentalClientTasks({
      isToolTask: () => false,
      getToolOutputValidator: () => undefined,
      async *requestStream() {
        yield { type: "result", result: { content: [], isError: false } };
      },
    } as never);
    const messages = [];
    for await (const message of tasks.callToolStream({ name: "weather", arguments: { city: "Mumbai" } })) {
      messages.push(message);
    }
    expect(messages).toHaveLength(1);
  });

  it("patches Google ADK FunctionTool execution", async () => {
    await instrumentGoogleAdk();
    const { FunctionTool } = await import("@google/adk");
    const tool = new FunctionTool({
      name: "weather",
      description: "Weather lookup",
      execute: async ({ city }: { city: string }) => city,
    });
    await expect(tool.runAsync({ args: { city: "Mumbai" }, toolContext: {} as never })).resolves.toBe("Mumbai");
  });

  it("patches Mistral hosted MCP connector calls", async () => {
    await instrumentMistralMcp();
    const { Connectors } = await import("@mistralai/mistralai/sdk/connectors");
    expect((Connectors.prototype.callTool as { __observraMistralMcpPatched?: boolean }).__observraMistralMcpPatched).toBe(true);
  });
});
