import { traceToolCall } from "../tracing/tool.js";

type ConnectorCall = (this: object, request: { toolName?: unknown; connectorCallToolRequest?: unknown }, ...args: unknown[]) => Promise<unknown>;
type ConnectorsPrototype = { callTool?: ConnectorCall };

let patched = false;

/** Trace Mistral's hosted MCP connector tool calls. */
export async function instrumentMistralMcp(): Promise<void> {
  if (patched) return;
  let module: { Connectors?: { prototype: ConnectorsPrototype } };
  try {
    const connectorsModule = "@mistralai/mistralai/sdk/connectors";
    module = await import(connectorsModule);
  } catch {
    return;
  }
  const prototype = module.Connectors?.prototype;
  const original = prototype?.callTool;
  if (!prototype || typeof original !== "function") return;
  if ((original as ConnectorCall & { __observraMistralMcpPatched?: boolean }).__observraMistralMcpPatched) {
    patched = true;
    return;
  }
  const wrapped: ConnectorCall = function observraMistralMcpTool(this: object, request, ...args) {
    const name = typeof request?.toolName === "string" ? request.toolName : "unknown";
    return traceToolCall({
      name: `mcp.${name}`,
      input: request?.connectorCallToolRequest,
      attributes: { "mcp.protocol": "MCP", "observra.sdk": "mistral" },
      operation: () => original.call(this, request, ...args),
    });
  };
  (wrapped as ConnectorCall & { __observraMistralMcpPatched?: boolean }).__observraMistralMcpPatched = true;
  prototype.callTool = wrapped;
  patched = true;
}
