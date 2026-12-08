import type { EnvironmentId } from "@t3tools/contracts";
import type { PluginLinkInterceptContext, PluginLinkInterceptor } from "@t3tools/plugin-sdk/web";
import { pluginSharedState } from "./features";

export type { PluginLinkInterceptContext, PluginLinkInterceptor };

export type CommandOutputLinkToken =
  | { readonly kind: "text"; readonly text: string; readonly href?: undefined }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

export interface StyledCommandOutputSpan<Style> {
  readonly text: string;
  readonly style: Style;
}

export type StyledCommandOutputToken<Style> =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly style: Style;
      readonly href?: undefined;
    }
  | {
      readonly kind: "link";
      readonly href: string;
      readonly segments: ReadonlyArray<StyledCommandOutputSpan<Style>>;
    };

interface LinkInterceptorEntry {
  readonly id: number;
  readonly ownerKey: string;
  readonly environmentId: EnvironmentId;
  readonly interceptor: PluginLinkInterceptor;
}

const linkInterceptorState = pluginSharedState("link-interceptors", () => ({
  nextId: 0,
  entries: new Map<number, LinkInterceptorEntry>(),
}));

export function registerPluginLinkInterceptor(
  ownerKey: string,
  environmentId: EnvironmentId,
  interceptor: PluginLinkInterceptor,
): () => void {
  const id = ++linkInterceptorState.nextId;
  linkInterceptorState.entries.set(id, {
    id,
    ownerKey,
    environmentId,
    interceptor,
  });
  return () => {
    linkInterceptorState.entries.delete(id);
  };
}

export function unregisterPluginLinkInterceptors(ownerKey: string): void {
  for (const [id, entry] of linkInterceptorState.entries) {
    if (entry.ownerKey === ownerKey) {
      linkInterceptorState.entries.delete(id);
    }
  }
}

export function dispatchPluginLinkInterceptors(context: PluginLinkInterceptContext): boolean {
  const targetEnvironmentId = context.environmentId;
  const frozenContext: PluginLinkInterceptContext = Object.freeze({
    href: context.href,
    source: context.source,
    environmentId: targetEnvironmentId,
    threadRef: context.threadRef ? Object.freeze({ ...context.threadRef }) : null,
  });
  const snapshot = [...linkInterceptorState.entries.values()];
  for (const entry of snapshot) {
    if (entry.environmentId !== targetEnvironmentId) continue;
    if (!linkInterceptorState.entries.has(entry.id)) continue;
    try {
      if (entry.interceptor(frozenContext) === true) {
        return true;
      }
    } catch (error) {
      console.error(
        `Plugin link interceptor (${entry.ownerKey}) failed for ${frozenContext.href}`,
        error,
      );
    }
  }
  return false;
}

const COMMAND_OUTPUT_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING_SENTENCE_PUNCTUATION_CHARS = new Set([".", ",", ";", ":", "!", "?"]);

function trimCommandOutputUrl(raw: string): string {
  let openParens = 0;
  let closeParens = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "(") openParens += 1;
    else if (ch === ")") closeParens += 1;
  }
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_SENTENCE_PUNCTUATION_CHARS.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ")" && closeParens > openParens) {
      closeParens -= 1;
      end -= 1;
      continue;
    }
    break;
  }
  return raw.slice(0, end);
}

export function tokenizeCommandOutputLinks(text: string): ReadonlyArray<CommandOutputLinkToken> {
  if (text.length === 0) return [];
  const tokens: CommandOutputLinkToken[] = [];
  let cursor = 0;
  for (const match of text.matchAll(COMMAND_OUTPUT_URL_PATTERN)) {
    const raw = match[0];
    const start = match.index;
    const href = trimCommandOutputUrl(raw);
    if (!/^https?:\/\/.+/.test(href)) continue;
    if (start > cursor) {
      tokens.push({ kind: "text", text: text.slice(cursor, start) });
    }
    tokens.push({ kind: "link", text: href, href });
    cursor = start + href.length;
  }
  if (cursor < text.length) {
    tokens.push({ kind: "text", text: text.slice(cursor) });
  }
  return tokens;
}

export function tokenizeStyledCommandOutputSpans<Style>(
  spans: ReadonlyArray<StyledCommandOutputSpan<Style>>,
): ReadonlyArray<StyledCommandOutputToken<Style>> {
  if (spans.length === 0) return [];
  let fullText = "";
  for (const span of spans) {
    fullText += span.text;
  }
  if (fullText.length === 0) return [];

  const linkTokens = tokenizeCommandOutputLinks(fullText);
  if (linkTokens.length === 1 && linkTokens[0]?.kind === "text") {
    const textTokens: StyledCommandOutputToken<Style>[] = [];
    for (const span of spans) {
      if (span.text.length > 0) {
        textTokens.push({ kind: "text", text: span.text, style: span.style });
      }
    }
    return textTokens;
  }

  const result: StyledCommandOutputToken<Style>[] = [];
  let spanIndex = 0;
  let spanOffset = 0;

  for (const token of linkTokens) {
    let remaining = token.text.length;
    if (token.kind === "text") {
      while (remaining > 0 && spanIndex < spans.length) {
        const span = spans[spanIndex]!;
        const available = span.text.length - spanOffset;
        if (available <= 0) {
          spanIndex += 1;
          spanOffset = 0;
          continue;
        }
        const take = Math.min(remaining, available);
        const text =
          spanOffset === 0 && take === span.text.length
            ? span.text
            : span.text.slice(spanOffset, spanOffset + take);
        result.push({ kind: "text", text, style: span.style });
        remaining -= take;
        spanOffset += take;
        if (spanOffset === span.text.length) {
          spanIndex += 1;
          spanOffset = 0;
        }
      }
    } else {
      const segments: StyledCommandOutputSpan<Style>[] = [];
      while (remaining > 0 && spanIndex < spans.length) {
        const span = spans[spanIndex]!;
        const available = span.text.length - spanOffset;
        if (available <= 0) {
          spanIndex += 1;
          spanOffset = 0;
          continue;
        }
        const take = Math.min(remaining, available);
        const text =
          spanOffset === 0 && take === span.text.length
            ? span.text
            : span.text.slice(spanOffset, spanOffset + take);
        segments.push({ text, style: span.style });
        remaining -= take;
        spanOffset += take;
        if (spanOffset === span.text.length) {
          spanIndex += 1;
          spanOffset = 0;
        }
      }
      result.push({ kind: "link", href: token.href, segments });
    }
  }

  return result;
}
