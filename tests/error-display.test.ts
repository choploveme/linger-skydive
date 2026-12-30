import { describe, expect, it } from "vitest";
import { formatUserFacingErrorLabel } from "../packages/core/src/live/error-display.js";

describe("formatUserFacingErrorLabel", () => {
  it("reports uncertainty without exposing the overlay transport code", () => {
    expect(formatUserFacingErrorLabel("overlay_dispatch_unconfirmed")).toBe(
      "Overlay delivery unconfirmed",
    );
  });

  it("maps raw provider baseUrl and missing model errors to a concise phrase", () => {
    expect(
      formatUserFacingErrorLabel(
        'No baseUrl configured for live HTTP provider "openai-compatible"',
      ),
    ).toBe("No model configured");
    expect(
      formatUserFacingErrorLabel(
        'No baseUrl configured for live Anthropic provider "anthropic"',
      ),
    ).toBe("No model configured");
    expect(formatUserFacingErrorLabel("MODEL_NOT_CONFIGURED")).toBe(
      "No model configured",
    );
  });

  it("maps network, timeout, auth, rate limit, server, permission, and voice errors accurately", () => {
    expect(formatUserFacingErrorLabel("Request timed out after 40100ms")).toBe(
      "Slow connection",
    );
    expect(
      formatUserFacingErrorLabel("TypeError: fetch failed ECONNREFUSED"),
    ).toBe("Connection failed");
    expect(
      formatUserFacingErrorLabel("HTTP 401 Unauthorized: invalid_api_key"),
    ).toBe("Invalid API key");
    expect(formatUserFacingErrorLabel("HTTP 429 Too Many Requests")).toBe(
      "Rate limit reached",
    );
    expect(formatUserFacingErrorLabel("HTTP 503 Service Unavailable")).toBe(
      "Model unavailable",
    );
    expect(formatUserFacingErrorLabel("Microphone permission denied")).toBe(
      "Permissions needed",
    );
    expect(formatUserFacingErrorLabel("Voice not configured")).toBe(
      "Voice not configured",
    );
    expect(formatUserFacingErrorLabel("Invalid voice key")).toBe(
      "Invalid voice key",
    );
    expect(formatUserFacingErrorLabel("voice_request_too_long")).toBe(
      "Recording too long",
    );
  });

  it("preserves concise brand/plain phrases and compacts noisy raw errors", () => {
    expect(formatUserFacingErrorLabel("Slow connection")).toBe(
      "Slow connection",
    );
    expect(formatUserFacingErrorLabel("OpenAI unreachable")).toBe(
      "OpenAI unreachable",
    );
    expect(formatUserFacingErrorLabel("需要授权: 屏幕录制")).toBe(
      "需要授权: 屏幕录制",
    );
    expect(
      formatUserFacingErrorLabel(
        'Unexpected JSON token at position 42: {"error":{"type":"internal"}}',
      ),
    ).toBe("Action failed");
  });
});
