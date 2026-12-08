import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import type { PluginOpenDraftOptions, PluginOpenDraftResult } from "@t3tools/plugin-sdk/web";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";

import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import type { createScratchProjectActions } from "~/hooks/useScratchProject";

export const PLUGIN_OPEN_DRAFT_EVENT = "t3:plugin:open-draft";

interface PluginOpenDraftDetail {
  readonly environmentId: EnvironmentId;
  readonly options: PluginOpenDraftOptions | undefined;
  /** Listeners answer during dispatch; a later call is ignored. */
  readonly accept: (result: Promise<PluginOpenDraftResult | null>) => void;
}

export interface PluginOpenDraftContext {
  readonly environmentId: EnvironmentId | null;
  readonly readProjects: () => ReadonlyArray<EnvironmentProject>;
  readonly handleNewThread: NewThreadHandler;
  readonly scratch: Pick<
    ReturnType<typeof createScratchProjectActions>,
    "scratchWorkspaceRootFor" | "openScratchProject"
  >;
}

/** Resolves to null when no mounted shell is showing the plugin's environment. */
export function requestPluginDraft(
  environmentId: EnvironmentId,
  options: PluginOpenDraftOptions | undefined,
): Promise<PluginOpenDraftResult | null> {
  const accepted: Promise<PluginOpenDraftResult | null>[] = [];
  let dispatching = true;
  const detail: PluginOpenDraftDetail = {
    environmentId,
    options,
    accept: (result) => {
      if (dispatching) accepted.push(result);
    },
  };
  window.dispatchEvent(new CustomEvent(PLUGIN_OPEN_DRAFT_EVENT, { detail }));
  dispatching = false;
  return accepted[0] ?? Promise.resolve(null);
}

function findProjectForCwd(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId,
  cwd: string,
): ScopedProjectRef | null {
  const rootLength = (project: EnvironmentProject) =>
    project.workspaceRoot.replace(/[\\/]+$/, "").length;
  const [closest] = projects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        project.archivedAt == null &&
        workspaceRelativeFilePath(cwd, project.workspaceRoot) !== null,
    )
    .toSorted((left, right) => rootLength(right) - rootLength(left));
  return closest ? scopeProjectRef(environmentId, closest.id) : null;
}

async function openDraft(
  environmentId: EnvironmentId,
  options: PluginOpenDraftOptions,
  { readProjects, handleNewThread, scratch }: PluginOpenDraftContext,
): Promise<PluginOpenDraftResult | null> {
  const { projectId, cwd, prompt, branch, worktreePath } = options;
  const promptOption = prompt === undefined ? {} : { prompt };
  const open = async (
    projectRef: ScopedProjectRef,
    threadOptions: Parameters<NewThreadHandler>[1],
  ) => {
    const opened = await handleNewThread(projectRef, threadOptions);
    return (
      opened && {
        draftId: String(opened.draftId),
        threadRef: scopeThreadRef(environmentId, opened.threadId),
      }
    );
  };

  const projectRef = projectId
    ? scopeProjectRef(environmentId, projectId)
    : cwd
      ? findProjectForCwd(readProjects(), environmentId, cwd)
      : null;
  if (projectRef) {
    return open(projectRef, {
      ...promptOption,
      ...(branch === undefined ? {} : { branch }),
      ...(worktreePath === undefined ? {} : { worktreePath }),
    });
  }

  // The scratch command waits for a connection, so an offline environment would never settle.
  if (scratch.scratchWorkspaceRootFor(environmentId) === null) return null;
  const project = await scratch.openScratchProject(environmentId);
  // A branch or worktree belongs to the project that was not found, not to scratch.
  return project && open(scopeProjectRef(environmentId, project.id), promptOption);
}

export function handlePluginOpenDraft(event: Event, context: PluginOpenDraftContext) {
  const { environmentId, options, accept } = (event as CustomEvent<PluginOpenDraftDetail>).detail;
  if (environmentId !== context.environmentId) return;
  accept(openDraft(environmentId, options ?? {}, context));
}
