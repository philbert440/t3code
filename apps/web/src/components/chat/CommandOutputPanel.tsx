import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import type { EnvironmentId, ScopedThreadRef, ThreadId, TurnItemId } from "@t3tools/contracts";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import { T, Var } from "gt-react";
import { Fragment, useLayoutEffect, useRef } from "react";

import { definePluginComponent } from "~/plugins/features";
import { dispatchPluginLinkInterceptors, tokenizeCommandOutputLinks } from "~/plugins/links";
import { useTheme } from "../../hooks/useTheme";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useInitialOutputReady, type TurnItemSource } from "./timelineRowContext";

const FOLLOW_SLACK_PX = 8;

export function useCommandOutputStreaming(environmentId: EnvironmentId): boolean {
  return (
    useServerConfigs().get(environmentId)?.environment.capabilities.commandOutputStreaming === true
  );
}

function renderCommandOutputText(
  text: string,
  environmentId: EnvironmentId,
  threadRef: ScopedThreadRef,
) {
  const tokens = tokenizeCommandOutputLinks(text);
  if (tokens.length === 1 && tokens[0]?.kind === "text") {
    return tokens[0].text;
  }
  let offset = 0;
  return tokens.map((token) => {
    const startOffset = offset;
    offset += token.text.length;
    return token.kind === "link" ? (
      <a
        key={startOffset}
        href={token.href}
        target="_blank"
        rel="noreferrer noopener"
        className="underline decoration-current/40 hover:decoration-current"
        onClick={(event) => {
          if (
            dispatchPluginLinkInterceptors({
              href: token.href,
              source: "command-output",
              environmentId,
              threadRef,
            })
          ) {
            event.preventDefault();
          }
        }}
      >
        {token.text}
      </a>
    ) : (
      token.text
    );
  });
}

/**
 * Output of one expanded command row: streams while the command runs, then
 * shows its final output. Mount it only when `useCommandOutputStreaming` holds
 * or a `source` serves the output.
 * It subscribes only while mounted, so collapsed rows and other threads receive nothing.
 */
function CommandOutputPanelImpl(props: {
  readonly onInitialOutputReady?: (() => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly source?: TurnItemSource["commandOutput"] | undefined;
}) {
  const input = { threadId: props.threadId, itemId: props.itemId };
  const { data, error } = useEnvironmentQuery<CommandOutputView, unknown>(
    props.source
      ? props.source(input)
      : orchestrationEnvironment.v2.commandOutput({ environmentId: props.environmentId, input }),
  );
  useInitialOutputReady(data === null && !error, props.onInitialOutputReady);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const text = data?.output.text ?? "";
  const { resolvedTheme } = useTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the output scroller's scrollTop to the bottom after each commit while the user follows
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && followRef.current) element.scrollTop = element.scrollHeight;
  });

  if (text.length === 0) {
    if (error) {
      return (
        <div className="text-destructive">
          <T>
            Couldn&apos;t load output: <Var>{error}</Var>
          </T>
        </div>
      );
    }
    if (data === null) {
      return (
        <div className="text-muted-foreground italic">
          <T>Loading output…</T>
        </div>
      );
    }
    return data.running ? null : (
      <div className="text-muted-foreground italic">
        <T>No output.</T>
      </div>
    );
  }
  // Parse after all hooks to preserve the text/theme compiler cache.
  const spans = terminalOutputSpans(text, TERMINAL_PALETTES[resolvedTheme]);
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  return (
    <div
      ref={scrollRef}
      onScroll={(event) => {
        const element = event.currentTarget;
        followRef.current =
          element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_SLACK_PX;
      }}
      className="max-h-80 overflow-auto text-muted-foreground"
    >
      {data?.output.truncated ? (
        <div className="italic">
          <T>Earlier output not shown</T>
        </div>
      ) : null}
      {spans.map((span, index) => {
        const content = renderCommandOutputText(span.text, props.environmentId, threadRef);
        return span.style === null ? (
          // Spans never reorder and are rebuilt on each update.
          // oxlint-disable-next-line react/no-array-index-key
          <Fragment key={index}>{content}</Fragment>
        ) : (
          // Spans never reorder and are rebuilt on each update.
          // oxlint-disable-next-line react/no-array-index-key
          <span key={index} style={span.style}>
            {content}
          </span>
        );
      })}
    </div>
  );
}

export const CommandOutputPanel = definePluginComponent(
  "chat.commandOutputPanel",
  CommandOutputPanelImpl,
);
