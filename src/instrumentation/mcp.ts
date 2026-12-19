import { traceToolCall, traceToolStream } from "../tracing/tool.js";

type CallTool = (this: object, params: { name?: unknown; arguments?: unknown }, ...args: unknown[]) => Promise<unknown>;
type ClientPrototype = { callTool?: CallTool };
type StreamCall = (this: object, params: { name?: unknown; arguments?: unknown }, ...args: unknown[]) => AsyncIterable<unknown>;
type TasksPrototype = { callToolStream?: StreamCall };

let patched = false;

/** Patch the optional official MCP client at its one tool-RPC entrypoint. */
export async function instrumentMcp(): Promise<void> {
  if (patched) return;

  let module: { Client?: { prototype: ClientPrototype } };
  try {
    const clientModule = "@modelcontextprotocol/sdk/client";
    module = await import(clientModule);
  } catch {
    return;
  }

  const prototype = module.Client?.prototype;
  const original = prototype?.callTool;
  if (!prototype || typeof original !== "function") return;
  if ((original as CallTool & { __observraMcpPatched?: boolean }).__observraMcpPatched) {
    patched = true;
    return;
  }

  const wrapped: CallTool = async function observraMcpCallTool(this: object, params, ...args) {
    const name = typeof params?.name === "string" ? params.name : "unknown";
    return traceToolCall({
      name: `mcp.${name}`,
      input: params?.arguments,
      attributes: { "mcp.protocol": "MCP" },
      isErrorResult: (result) => Boolean(result && typeof result === "object" && (result as { isError?: unknown }).isError),
      operation: () => original.call(this, params, ...args),
    });
  };
  (wrapped as CallTool & { __observraMcpPatched?: boolean }).__observraMcpPatched = true;
  prototype.callTool = wrapped;
  await patchTaskStreams();
  patched = true;
}

async function patchTaskStreams(): Promise<void> {
  let module: { ExperimentalClientTasks?: { prototype: TasksPrototype } };
  try {
    const tasksModule = "@modelcontextprotocol/sdk/experimental/tasks/client";
    module = await import(tasksModule);
  } catch {
    return;
  }
  const prototype = module.ExperimentalClientTasks?.prototype;
  const original = prototype?.callToolStream;
  if (!prototype || typeof original !== "function") return;
  if ((original as StreamCall & { __observraMcpPatched?: boolean }).__observraMcpPatched) return;

  const wrapped: StreamCall = function observraMcpCallToolStream(this: object, params, ...args) {
    const name = typeof params?.name === "string" ? params.name : "unknown";
    return traceToolStream({
      name: `mcp.${name}`,
      input: params?.arguments,
      attributes: { "mcp.protocol": "MCP", "mcp.task_stream": true },
      isErrorResult: (result) => Boolean(result && typeof result === "object" && (result as { result?: { isError?: unknown } }).result?.isError),
      operation: () => original.call(this, params, ...args),
    });
  };
  (wrapped as StreamCall & { __observraMcpPatched?: boolean }).__observraMcpPatched = true;
  prototype.callToolStream = wrapped;
}
