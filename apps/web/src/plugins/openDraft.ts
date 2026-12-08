import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@t3tools/contracts";
import type { PluginOpenDraftOptions, PluginOpenDraftResult } from "@t3tools/plugin-sdk/web";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";

import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import type { createScratchProjectActions } from "~/hooks/useScratchProject";
import { pluginSharedState } from "./features";

type PluginDraftHandler = (
  options: PluginOpenDraftOptions,
  isActive: () => boolean,
) => Promise<PluginOpenDraftResult | null>;

// Module state instead of a window event, so page scripts cannot open drafts.
const openDraftHandlers = pluginSharedState(
  "open-draft-handlers",
  () => new Map<EnvironmentId, PluginDraftHandler>(),
);

export interface PluginOpenDraftContext {
  readonly readProjects: () => ReadonlyArray<EnvironmentProject>;
  readonly handleNewThread: NewThreadHandler;
  readonly scratch: Pick<
    ReturnType<typeof createScratchProjectActions>,
    "scratchWorkspaceRootFor" | "openScratchProject"
  >;
}

/** Answers draft requests for the environment the shell shows, until the returned cleanup runs. */
export function registerPluginDraftHandler(
  environmentId: EnvironmentId,
  readContext: () => PluginOpenDraftContext,
): () => void {
  const handler: PluginDraftHandler = (options, isActive) =>
    openDraft(environmentId, options, readContext(), isActive);
  openDraftHandlers.set(environmentId, handler);
  return () => {
    if (openDraftHandlers.get(environmentId) === handler) openDraftHandlers.delete(environmentId);
  };
}

/**
 * Resolves to null when no mounted shell is showing the plugin's environment, or when the
 * plugin or that shell goes away before the draft opens.
 */
export function requestPluginDraft(
  environmentId: EnvironmentId,
  options: PluginOpenDraftOptions | undefined,
  isActive: () => boolean,
): Promise<PluginOpenDraftResult | null> {
  const handler = openDraftHandlers.get(environmentId);
  if (!handler) return Promise.resolve(null);
  return handler(
    options ?? {},
    () => isActive() && openDraftHandlers.get(environmentId) === handler,
  );
}

function findProjectById(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): ScopedProjectRef | null {
  const exists = projects.some(
    (project) =>
      project.environmentId === environmentId &&
      project.id === projectId &&
      project.archivedAt == null,
  );
  return exists ? scopeProjectRef(environmentId, projectId) : null;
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
  isActive: () => boolean,
): Promise<PluginOpenDraftResult | null> {
  const { projectId, cwd, prompt, branch, worktreePath } = options;
  const promptOption = prompt === undefined ? {} : { prompt };
  const open = async (
    projectRef: ScopedProjectRef,
    threadOptions: Parameters<NewThreadHandler>[1],
  ) => {
    const opened = await handleNewThread(projectRef, {
      ...threadOptions,
      sameEnvironmentOnly: true,
      environmentSelection: "manual",
      isActive,
    });
    return (
      opened && {
        draftId: String(opened.draftId),
        threadRef: scopeThreadRef(environmentId, opened.threadId),
      }
    );
  };

  const projectRef = projectId
    ? findProjectById(readProjects(), environmentId, projectId)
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
  if (!isActive()) return null;
  // A branch or worktree belongs to the project that was not found, not to scratch.
  return project && open(scopeProjectRef(environmentId, project.id), promptOption);
}
