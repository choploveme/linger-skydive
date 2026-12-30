/**
 * Converts verbose internal runtime/provider/HTTP exceptions into concise,
 * human-readable status pill messages (2–5 words) for the Skydive floating HUD.
 */
export function formatUserFacingErrorLabel(raw: string): string {
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/^error:\s*/i, "")
    .trim();
  if (!cleaned) return "Action failed";

  const lower = cleaned.toLowerCase();
  if (lower === "overlay_dispatch_unconfirmed") {
    return "Overlay delivery unconfirmed";
  }

  // Check OS permissions before voice keywords so "Microphone permission denied"
  // points the user to permissions instead of generic "Voice unavailable".
  if (
    lower.includes("permission") ||
    lower.includes("accessibility") ||
    lower.includes("screen recording") ||
    cleaned.includes("权限") ||
    cleaned.includes("需要授权")
  ) {
    return cleaned.length <= 24 ? cleaned : "Permissions needed";
  }

  if (
    lower.includes("no baseurl configured") ||
    lower.includes("model_not_configured") ||
    lower.includes("no model configured") ||
    lower.includes("model not configured") ||
    lower.includes("missing api key") ||
    lower.includes("no api key") ||
    lower.includes("api key not configured") ||
    lower.includes("provider not configured")
  ) {
    return "No model configured";
  }

  if (
    lower.includes("invalid voice key") ||
    (lower.includes("voice") &&
      (/\b(401|403)\b/.test(lower) ||
        lower.includes("rejected") ||
        lower.includes("invalid")))
  ) {
    return "Invalid voice key";
  }

  if (
    /\b(401|403)\b/.test(lower) ||
    lower.includes("unauthorized") ||
    lower.includes("invalid api key") ||
    lower.includes("invalid_api_key") ||
    lower.includes("authentication failed") ||
    lower.includes("key was rejected")
  ) {
    return "Invalid API key";
  }

  if (
    /\b429\b/.test(lower) ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("too many requests") ||
    lower.includes("insufficient_quota") ||
    lower.includes("quota exceeded")
  ) {
    return "Rate limit reached";
  }

  if (
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("etimedout") ||
    lower.includes("slow connection") ||
    lower.includes("deadline exceeded")
  ) {
    return "Slow connection";
  }

  if (
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed") ||
    lower.includes("network error") ||
    lower.includes("could not reach") ||
    lower.includes("connection failed") ||
    lower.includes("socket hang up") ||
    lower.includes("offline")
  ) {
    return "Connection failed";
  }

  if (
    /\b(500|502|503|504)\b/.test(lower) ||
    lower.includes("overloaded") ||
    lower.includes("service unavailable") ||
    lower.includes("model unavailable") ||
    lower.includes("bad gateway") ||
    lower.includes("internal server error")
  ) {
    return "Model unavailable";
  }

  if (/\b404\b/.test(lower) || lower.includes("model not found")) {
    return "Model not found";
  }

  if (
    lower.includes("recording too long") ||
    lower.includes("recording cancelled") ||
    lower.includes("request too long") ||
    lower.includes("voice_hold_too_long") ||
    lower.includes("voice_request_too_long")
  ) {
    return "Recording too long";
  }

  if (
    lower.includes("voice not configured") ||
    lower.includes("ptt_stt_unconfigured") ||
    lower.includes("speech provider")
  ) {
    return "Voice not configured";
  }

  if (
    lower.includes("speech") ||
    lower.includes("transcription") ||
    lower.includes("voice") ||
    lower.includes("microphone")
  ) {
    return "Voice unavailable";
  }

  // Keep already-concise plain-language messages untouched, unless they contain
  // raw technical artifacts (quotes, JSON braces, URLs, config keys, stack noise).
  const looksTechnical =
    cleaned.includes('"') ||
    cleaned.includes("{") ||
    cleaned.includes("http://") ||
    cleaned.includes("https://") ||
    /\b(?:baseUrl|apiKey|statusCode|http|err|econn|etimedout|stack|trace|provider)\b/i.test(
      cleaned,
    );

  if (!looksTechnical && cleaned.length <= 32) {
    return cleaned;
  }

  return "Action failed";
}
