import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { requireConfig } from "../config.js";
import { ATTR } from "./conventions.js";

export interface TraceToolCallOptions<T> {
  name: string;
  input?: unknown;
  attributes?: Record<string, string | number | boolean>;
  isErrorResult?: (result: T) => boolean;
  operation: () => T | Promise<T>;
}

export interface TraceToolStreamOptions<T> extends Omit<TraceToolCallOptions<unknown>, "operation" | "isErrorResult"> {
  operation: () => AsyncIterable<T>;
  isErrorResult?: (result: T) => boolean;
}

function text(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function set(span: { setAttribute: (key: string, value: string | number | boolean) => void }, key: string, value: string | number | boolean): void {
  try {
    span.setAttribute(key, value);
  } catch {
    // Telemetry must not alter tool execution.
  }
}

/** Trace a user-owned tool callback, including its real execution duration. */
export async function traceTool<T>(
  name: string,
  input: unknown,
  operation: () => T | Promise<T>,
): Promise<T> {
  return traceToolCall({ name, input, operation });
}

/** Shared implementation for framework and MCP instrumentation. */
export async function traceToolCall<T>(options: TraceToolCallOptions<T>): Promise<T> {
  let tracer;
  try {
    tracer = requireConfig().tracer;
  } catch {
    return options.operation();
  }
  return tracer.startActiveSpan(`tool.${options.name}`, { kind: SpanKind.INTERNAL }, async (span) => {
    try {
      set(span, ATTR.TOOL_NAME, options.name);
      if (options.input !== undefined) set(span, ATTR.TOOL_PARAMETERS, text(options.input));
      for (const [key, value] of Object.entries(options.attributes ?? {})) set(span, key, value);

      const result = await options.operation();
      set(span, ATTR.TOOL_RESULT, text(result));
      try {
        span.setStatus(
          options.isErrorResult?.(result)
            ? { code: SpanStatusCode.ERROR, message: "Tool returned an error" }
            : { code: SpanStatusCode.OK },
        );
      } catch {
        // Telemetry must not alter tool execution.
      }
      return result;
    } catch (error) {
      try {
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
      } catch {
        // Telemetry must not replace the tool's error.
      }
      throw error;
    } finally {
      try {
        span.end();
      } catch {
        // Telemetry must not alter tool execution.
      }
    }
  });
}

/** Trace an async tool-result stream until it completes, throws, or is cancelled. */
export async function* traceToolStream<T>(options: TraceToolStreamOptions<T>): AsyncGenerator<T, void, undefined> {
  let tracer;
  try {
    tracer = requireConfig().tracer;
  } catch {
    yield* options.operation();
    return;
  }

  const span = tracer.startSpan(`tool.${options.name}`, { kind: SpanKind.INTERNAL });
  try {
    set(span, ATTR.TOOL_NAME, options.name);
    if (options.input !== undefined) set(span, ATTR.TOOL_PARAMETERS, text(options.input));
    for (const [key, value] of Object.entries(options.attributes ?? {})) set(span, key, value);
    for await (const result of options.operation()) {
      set(span, ATTR.TOOL_RESULT, text(result));
      if (options.isErrorResult?.(result)) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: "Tool returned an error" });
      }
      yield result;
    }
    span.setStatus({ code: SpanStatusCode.OK });
  } catch (error) {
    try {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
    } catch {
      // Telemetry must not replace the tool's error.
    }
    throw error;
  } finally {
    try {
      span.end();
    } catch {
      // Telemetry must not alter tool execution.
    }
  }
}
