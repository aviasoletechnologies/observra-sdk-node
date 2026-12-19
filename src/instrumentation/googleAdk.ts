import { traceToolCall } from "../tracing/tool.js";

type ToolMethod = (this: object, request: { args?: unknown }, ...args: unknown[]) => Promise<unknown>;
type ToolConstructor = { prototype: { runAsync?: ToolMethod } };

let patched = false;

/** Trace Google ADK user tools and its MCP-tool adapter. */
export async function instrumentGoogleAdk(): Promise<void> {
  if (patched) return;

  let module: Record<string, unknown> & { BaseTool?: ToolConstructor };
  try {
    const adkModule = "@google/adk";
    module = await import(adkModule);
  } catch {
    return;
  }

  const basePrototype = module.BaseTool?.prototype;
  if (!basePrototype) return;
  let changed = false;
  for (const value of Object.values(module)) {
    if (typeof value !== "function") continue;
    const constructor = value as ToolConstructor;
    const prototype = constructor?.prototype;
    const original = prototype?.runAsync;
    if (!prototype || typeof original !== "function" || !isAdkTool(prototype, basePrototype)) continue;
    if ((original as ToolMethod & { __observraAdkPatched?: boolean }).__observraAdkPatched) {
      changed = true;
      continue;
    }

    const wrapped: ToolMethod = async function observraAdkRunAsync(this: object, request, ...args) {
      const name = typeof (this as { name?: unknown }).name === "string" ? (this as { name: string }).name : "unknown";
      return traceToolCall({
        name: `adk.${name}`,
        input: request?.args,
        attributes: { "observra.framework": "google-adk" },
        operation: () => original.call(this, request, ...args),
      });
    };
    (wrapped as ToolMethod & { __observraAdkPatched?: boolean }).__observraAdkPatched = true;
    prototype.runAsync = wrapped;
    changed = true;
  }
  patched = changed;
}

function isAdkTool(prototype: object, basePrototype: object): boolean {
  for (let current: object | null = prototype; current; current = Object.getPrototypeOf(current) as object | null) {
    if (current === basePrototype) return true;
  }
  return false;
}
