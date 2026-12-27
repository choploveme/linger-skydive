import {
  isLoopbackHostname,
  loopbackFetch,
} from "../transport/loopback-http.js";
import type { JevConnection } from "../voice/jev-intent.js";
import {
  isLocalOrPrivateLanBaseUrl,
  type ResolvedLiveModelConfig,
} from "./model-client.js";

/** Local PolyStrata and its LAN gateways usually look like ordinary
 * openai-compatible servers. Only probe the configured API itself, never an
 * inferred port, another provider or a public hostname containing a keyword. */
export function voiceIntentConnection(
  cfg: ResolvedLiveModelConfig,
): JevConnection | undefined {
  if (
    cfg.transport !== "http" ||
    !cfg.baseUrl ||
    ![
      "openai-compatible",
      "openai",
      "openai-responses",
      "polystrata",
      "local-vllm",
    ].includes(cfg.provider) ||
    cfg.wireProtocol === "anthropic"
  )
    return;
  let base: URL;
  try {
    base = new URL(cfg.baseUrl);
  } catch {
    return;
  }
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !["http:", "https:"].includes(base.protocol)
  )
    return;

  const local = isLocalOrPrivateLanBaseUrl(cfg.baseUrl);
  const hosted = /(^|\.)polystrata\.(ai|dev)$/i.test(base.hostname);
  if (
    !local &&
    !(base.protocol === "https:" && (hosted || cfg.provider === "polystrata"))
  )
    return;
  const path = base.pathname.replace(/\/+$/, "");
  base.pathname = (path.endsWith("/v1") ? path : path + "/v1") + "/classifier";
  const headers = new Headers(cfg.headers);
  if (cfg.apiKey && !headers.has("authorization"))
    headers.set("authorization", "Bearer " + cfg.apiKey);
  return {
    endpoint: base.href,
    model: cfg.model,
    headers: Object.fromEntries(headers.entries()),
    fetchFn:
      cfg.fetchFn ??
      (base.protocol === "http:" && isLoopbackHostname(base.hostname)
        ? loopbackFetch
        : fetch),
  };
}
