import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchPluginLinkInterceptors,
  registerPluginLinkInterceptor,
  tokenizeCommandOutputLinks,
  unregisterPluginLinkInterceptors,
} from "./links";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const THREAD_1 = ThreadId.make("thread-1");

const registeredOwners = new Set<string>();

function registerTracked(
  ownerKey: string,
  environmentId: EnvironmentId,
  interceptor: Parameters<typeof registerPluginLinkInterceptor>[2],
) {
  registeredOwners.add(ownerKey);
  return registerPluginLinkInterceptor(ownerKey, environmentId, interceptor);
}

afterEach(() => {
  for (const ownerKey of registeredOwners) {
    unregisterPluginLinkInterceptors(ownerKey);
  }
  registeredOwners.clear();
  vi.restoreAllMocks();
});

describe("plugin link interceptors", () => {
  it("dispatches registered interceptors in order and passes full context", () => {
    const calls: string[] = [];
    const seenContexts: unknown[] = [];

    registerTracked("env-a:plugin-1#1", ENV_A, (context) => {
      calls.push("first");
      seenContexts.push(context);
      return false;
    });
    registerTracked("env-a:plugin-2#1", ENV_A, (context) => {
      calls.push("second");
      seenContexts.push(context);
      return undefined;
    });

    const context = {
      href: "https://example.com/run/42",
      source: "chat-markdown" as const,
      environmentId: ENV_A,
      threadRef: { environmentId: ENV_A, threadId: THREAD_1 },
    };

    expect(dispatchPluginLinkInterceptors(context)).toBe(false);
    expect(calls).toEqual(["first", "second"]);
    expect(seenContexts).toEqual([context, context]);
  });

  it("short-circuits immediately on the first interceptor returning true", () => {
    const calls: string[] = [];

    registerTracked("env-a:plugin-1#1", ENV_A, () => {
      calls.push("first");
      return false;
    });
    registerTracked("env-a:plugin-2#1", ENV_A, () => {
      calls.push("second");
      return true;
    });
    registerTracked("env-a:plugin-3#1", ENV_A, () => {
      calls.push("third");
      return true;
    });

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/claim",
        source: "command-output",
        environmentId: ENV_A,
        threadRef: null,
      }),
    ).toBe(true);
    expect(calls).toEqual(["first", "second"]);
  });

  it("disposes only the specific handle when its disposer is called", () => {
    const calls: string[] = [];

    const disposeFirst = registerTracked("env-a:plugin-1#1", ENV_A, () => {
      calls.push("first");
    });
    registerTracked("env-a:plugin-1#1", ENV_A, () => {
      calls.push("second");
    });

    disposeFirst();
    // Repeated disposal is idempotent and must not affect sibling interceptors.
    disposeFirst();

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/test",
        source: "chat-markdown",
        environmentId: ENV_A,
      }),
    ).toBe(false);
    expect(calls).toEqual(["second"]);
  });

  it("removes all interceptors for an ownerKey via unregisterPluginLinkInterceptors", () => {
    const calls: string[] = [];

    registerTracked("env-a:plugin-1#1", ENV_A, () => {
      calls.push("owner-1-a");
    });
    registerTracked("env-a:plugin-1#1", ENV_A, () => {
      calls.push("owner-1-b");
    });
    registerTracked("env-a:plugin-1#2", ENV_A, () => {
      calls.push("owner-2");
    });

    unregisterPluginLinkInterceptors("env-a:plugin-1#1");

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/test",
        source: "chat-markdown",
        environmentId: ENV_A,
      }),
    ).toBe(false);
    expect(calls).toEqual(["owner-2"]);
  });

  it("isolates interceptors by environmentId", () => {
    const calls: string[] = [];

    registerTracked("env-a:plugin#1", ENV_A, () => {
      calls.push("env-a");
      return true;
    });
    registerTracked("env-b:plugin#1", ENV_B, () => {
      calls.push("env-b");
      return false;
    });

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/only-b",
        source: "chat-markdown",
        environmentId: ENV_B,
      }),
    ).toBe(false);
    expect(calls).toEqual(["env-b"]);

    calls.length = 0;

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/only-a",
        source: "chat-markdown",
        environmentId: ENV_A,
      }),
    ).toBe(true);
    expect(calls).toEqual(["env-a"]);
  });

  it("isolates throwing interceptors and continues dispatching subsequent ones", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: string[] = [];

    registerTracked("env-a:broken#1", ENV_A, () => {
      calls.push("broken");
      throw new Error("boom");
    });
    registerTracked("env-a:healthy#1", ENV_A, () => {
      calls.push("healthy");
      return true;
    });

    expect(
      dispatchPluginLinkInterceptors({
        href: "https://example.com/resilient",
        source: "command-output",
        environmentId: ENV_A,
      }),
    ).toBe(true);
    expect(calls).toEqual(["broken", "healthy"]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe("tokenizeCommandOutputLinks", () => {
  it("returns an empty array for empty text and a single text token when no URLs exist", () => {
    expect(tokenizeCommandOutputLinks("")).toEqual([]);
    expect(tokenizeCommandOutputLinks("plain output without links")).toEqual([
      { kind: "text", text: "plain output without links" },
    ]);
  });

  it("tokenizes http and https URLs embedded in command output", () => {
    expect(
      tokenizeCommandOutputLinks(
        "Preview: https://example.com/builds/123?tab=logs#L4 and http://localhost:3000/status",
      ),
    ).toEqual([
      { kind: "text", text: "Preview: " },
      {
        kind: "link",
        text: "https://example.com/builds/123?tab=logs#L4",
        href: "https://example.com/builds/123?tab=logs#L4",
      },
      { kind: "text", text: " and " },
      {
        kind: "link",
        text: "http://localhost:3000/status",
        href: "http://localhost:3000/status",
      },
    ]);
  });

  it("trims trailing sentence punctuation such as period, comma, colon, semicolon, bang, and question mark", () => {
    expect(
      tokenizeCommandOutputLinks(
        "See https://example.com/a., https://example.com/b, https://example.com/c; https://example.com/d: https://example.com/e! https://example.com/f?",
      ),
    ).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "https://example.com/a", href: "https://example.com/a" },
      { kind: "text", text: "., " },
      { kind: "link", text: "https://example.com/b", href: "https://example.com/b" },
      { kind: "text", text: ", " },
      { kind: "link", text: "https://example.com/c", href: "https://example.com/c" },
      { kind: "text", text: "; " },
      { kind: "link", text: "https://example.com/d", href: "https://example.com/d" },
      { kind: "text", text: ": " },
      { kind: "link", text: "https://example.com/e", href: "https://example.com/e" },
      { kind: "text", text: "! " },
      { kind: "link", text: "https://example.com/f", href: "https://example.com/f" },
      { kind: "text", text: "?" },
    ]);
  });

  it("trims unbalanced trailing parentheses while preserving balanced parentheses inside URLs", () => {
    expect(
      tokenizeCommandOutputLinks(
        "(see https://example.com/docs) and (read https://en.wikipedia.org/wiki/Foo_(bar)).",
      ),
    ).toEqual([
      { kind: "text", text: "(see " },
      { kind: "link", text: "https://example.com/docs", href: "https://example.com/docs" },
      { kind: "text", text: ") and (read " },
      {
        kind: "link",
        text: "https://en.wikipedia.org/wiki/Foo_(bar)",
        href: "https://en.wikipedia.org/wiki/Foo_(bar)",
      },
      { kind: "text", text: ")." },
    ]);
  });

  it("stops before angle brackets, quotes, and backticks, and ignores bare schemes", () => {
    expect(
      tokenizeCommandOutputLinks(
        `open <https://example.com/angle> "https://example.com/quote" \`https://example.com/tick\` https://.`,
      ),
    ).toEqual([
      { kind: "text", text: "open <" },
      { kind: "link", text: "https://example.com/angle", href: "https://example.com/angle" },
      { kind: "text", text: '> "' },
      { kind: "link", text: "https://example.com/quote", href: "https://example.com/quote" },
      { kind: "text", text: '" `' },
      { kind: "link", text: "https://example.com/tick", href: "https://example.com/tick" },
      { kind: "text", text: "` https://." },
    ]);
  });
});
