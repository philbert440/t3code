import type { EnvironmentId } from "@t3tools/contracts";
import type { PluginLinkInterceptContext, PluginLinkInterceptor } from "@t3tools/plugin-sdk/web";
import { pluginSharedState } from "./features";

export type { PluginLinkInterceptContext, PluginLinkInterceptor };

export type CommandOutputLinkToken =
  | { readonly kind: "text"; readonly text: string; readonly href?: undefined }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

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
  const snapshot = [...linkInterceptorState.entries.values()];
  for (const entry of snapshot) {
    if (entry.environmentId !== context.environmentId) continue;
    if (!linkInterceptorState.entries.has(entry.id)) continue;
    try {
      if (entry.interceptor(context) === true) {
        return true;
      }
    } catch (error) {
      console.error(
        `Plugin link interceptor (${entry.ownerKey}) failed for ${context.href}`,
        error,
      );
    }
  }
  return false;
}

const COMMAND_OUTPUT_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING_SENTENCE_PUNCTUATION_PATTERN = /[.,;:!?]$/;

function trimCommandOutputUrl(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    if (TRAILING_SENTENCE_PUNCTUATION_PATTERN.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    if (url.endsWith(")")) {
      let openParens = 0;
      let closeParens = 0;
      for (const ch of url) {
        if (ch === "(") openParens += 1;
        else if (ch === ")") closeParens += 1;
      }
      if (closeParens > openParens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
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
