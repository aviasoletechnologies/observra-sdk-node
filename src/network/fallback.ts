/** Only errors which prove no gateway HTTP request was delivered are safe to replay. */
const SAFE_CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
]);

/** Returns only known pre-connect codes, keeping arbitrary error data out of logs. */
export function gatewayConnectFailureCode(error: unknown): string | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const value = current as { code?: unknown; cause?: unknown };
    if (typeof value.code === "string" && SAFE_CONNECT_ERROR_CODES.has(value.code)) return value.code;
    current = value.cause;
  }

  return undefined;
}

export function notifyGatewayFallback(provider: string, failureCode: string): void {
  console.warn(
    "[Observra] Gateway connection failed before delivery (%s). Retrying this request directly with provider %s.",
    failureCode,
    provider,
  );
}

export const GATEWAY_FALLBACK_COOLDOWN_MS = 10_000;
