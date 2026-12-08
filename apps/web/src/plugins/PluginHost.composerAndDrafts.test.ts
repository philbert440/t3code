import { EnvironmentId, PluginStatus, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { builtinClientPlugins } from "./builtin";
import { pluginContributions } from "./contributions";
import { type PluginOpenDraftContext, registerPluginDraftHandler } from "./openDraft";
import { type ClientPluginSdk, createClientPluginRuntime } from "./PluginHost";

// The compiled plugins load every application surface; these tests supply their own.
vi.mock("./builtin", () => ({ builtinClientPlugins: new Map() }));

const environmentId = EnvironmentId.make("local");
const otherEnvironmentId = EnvironmentId.make("remote");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const opened = { draftId: DraftId.make("draft-1"), threadId: ThreadId.make("draft-thread-1") };
const openedResult = {
  draftId: "draft-1",
  threadRef: { environmentId, threadId: opened.threadId },
};
/** Every plugin draft stays in the plugin's environment and stops with the plugin. */
const pinned = {
  sameEnvironmentOnly: true,
  environmentSelection: "manual",
  isActive: expect.any(Function),
};
const decodePluginStatus = Schema.decodeUnknownSync(PluginStatus);

function pluginStatus(permissions: readonly string[]) {
  return decodePluginStatus({
    manifest: {
      id: "test.plugin",
      apiVersion: 1,
      name: "Test",
      version: "1.0.0",
      permissions,
    },
    source: "builtin",
    enabled: true,
    status: "active",
    revision: 1,
  });
}

async function activatePlugin(permissions: readonly string[], status = pluginStatus(permissions)) {
  const committed = Promise.withResolvers<void>();
  let host: ClientPluginSdk | undefined;
  builtinClientPlugins.set("test.plugin", {
    activate: (sdk) => {
      host = sdk;
    },
  });
  const unsubscribe = pluginContributions.subscribe(() => committed.resolve());
  const runtime = createClientPluginRuntime(environmentId, "http://localhost");
  runtime.reconcile({ revision: 1, plugins: [status] });
  await committed.promise;
  unsubscribe();
  if (!host) throw new Error("The test plugin did not activate.");
  return { host, [Symbol.dispose]: runtime.dispose };
}

function project(id: string, workspaceRoot: string, overrides: Partial<EnvironmentProject> = {}) {
  return {
    id: ProjectId.make(id),
    environmentId,
    workspaceRoot,
    ...overrides,
  } as EnvironmentProject;
}

let unregisterDraftHandler = () => {};

function listenForDrafts(
  overrides: Partial<PluginOpenDraftContext> = {},
  shownEnvironmentId = environmentId,
) {
  const handleNewThread = vi.fn<PluginOpenDraftContext["handleNewThread"]>(async () => opened);
  const context: PluginOpenDraftContext = {
    readProjects: () => [],
    handleNewThread,
    scratch: {
      scratchWorkspaceRootFor: () => "/scratch",
      openScratchProject: async () => project("scratch", "/scratch"),
    },
    ...overrides,
  };
  unregisterDraftHandler = registerPluginDraftHandler(shownEnvironmentId, () => context);
  return handleNewThread;
}

const readPrompt = () =>
  useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? null;

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
});
afterEach(() => {
  unregisterDraftHandler();
  vi.unstubAllGlobals();
});

it("ignores permissions a plugin adds to its manifest", async () => {
  const handleNewThread = listenForDrafts();
  const status = pluginStatus(["client:services"]);
  const expectDenied = async (host: ClientPluginSdk) => {
    expect(() => host.composer.insertText(threadRef, "new")).toThrow("permission");
    await expect(host.threads.openDraft()).rejects.toThrow("permission");
  };
  using plugin = await activatePlugin([], status);
  (plugin.host.manifest.permissions as string[]).push("ui", "actions", "routing");
  await expectDenied(plugin.host);
  using reactivated = await activatePlugin([], status);
  await expectDenied(reactivated.host);
  // The check reads its own snapshot, not the status the app holds.
  (status.manifest.permissions as string[]).push("ui", "actions", "routing");
  await expectDenied(reactivated.host);
  expect(readPrompt()).toBeNull();
  expect(handleNewThread).not.toHaveBeenCalled();
});

describe("host.composer.insertText", () => {
  it.each([
    { mode: undefined, existing: "old", text: "new", expected: "old\n\nnew" },
    { mode: "append", existing: "", text: "new", expected: "new" },
    { mode: "append", existing: "old", text: "", expected: "old" },
    { mode: "prepend", existing: "old", text: "new", expected: "new\n\nold" },
    { mode: "prepend", existing: "", text: "new", expected: "new" },
    { mode: "prepend", existing: "old", text: "", expected: "old" },
    { mode: "replace", existing: "old", text: "new", expected: "new" },
    { mode: "replace", existing: "old", text: "", expected: null },
  ] as const)(
    "$mode puts '$text' into a draft holding '$existing'",
    async ({ mode, existing, text, expected }) => {
      using plugin = await activatePlugin(["ui"]);
      useComposerDraftStore.getState().setPrompt(threadRef, existing);
      plugin.host.composer.insertText(threadRef, text, mode && { mode });
      expect(readPrompt()).toBe(expected);
    },
  );

  it("requires ui or actions permission", async () => {
    using denied = await activatePlugin(["routing"]);
    expect(() => denied.host.composer.insertText(threadRef, "new")).toThrow("permission");
    expect(readPrompt()).toBeNull();
    using allowed = await activatePlugin(["actions"]);
    allowed.host.composer.insertText(threadRef, "new");
    expect(readPrompt()).toBe("new");
  });

  it("rejects other environments and disposed generations", async () => {
    const plugin = await activatePlugin(["ui"]);
    const remoteRef = { ...threadRef, environmentId: otherEnvironmentId };
    expect(() => plugin.host.composer.insertText(remoteRef, "new")).toThrow("environment");
    plugin[Symbol.dispose]();
    expect(() => plugin.host.composer.insertText(threadRef, "new")).toThrow("after activation");
    expect(useComposerDraftStore.getState().draftsByThreadKey).toEqual({});
  });
});

describe("host.threads.openDraft", () => {
  it("opens the requested project with its prompt and workspace", async () => {
    using plugin = await activatePlugin(["routing"]);
    const handleNewThread = listenForDrafts({ readProjects: () => [project("app", "/app")] });
    const workspace = { prompt: "Plan", branch: "main", worktreePath: null };
    await expect(
      plugin.host.threads.openDraft({ projectId: ProjectId.make("app"), ...workspace }),
    ).resolves.toEqual(openedResult);
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(
      { environmentId, projectId: "app" },
      { ...workspace, ...pinned },
    );
  });

  it.each(["missing", "archived", "remote"])(
    "opens scratch when the requested project is %s",
    async (projectId) => {
      using plugin = await activatePlugin(["routing"]);
      const handleNewThread = listenForDrafts({
        readProjects: () => [
          project("archived", "/archived", { archivedAt: "2026-01-01T00:00:00.000Z" }),
          project("remote", "/remote", { environmentId: otherEnvironmentId }),
        ],
      });
      await expect(
        plugin.host.threads.openDraft({
          projectId: ProjectId.make(projectId),
          prompt: "Plan",
          branch: "main",
        }),
      ).resolves.toEqual(openedResult);
      expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(
        { environmentId, projectId: "scratch" },
        { prompt: "Plan", ...pinned },
      );
    },
  );

  it.each(["the plugin is disposed", "the app leaves the environment"])(
    "opens nothing when %s while scratch is pending",
    async (reason) => {
      using plugin = await activatePlugin(["routing"]);
      const scratchProject = Promise.withResolvers<EnvironmentProject>();
      const handleNewThread = listenForDrafts({
        scratch: {
          scratchWorkspaceRootFor: () => "/scratch",
          openScratchProject: () => scratchProject.promise,
        },
      });
      const opening = plugin.host.threads.openDraft({ prompt: "Plan" });
      if (reason === "the plugin is disposed") plugin[Symbol.dispose]();
      else unregisterDraftHandler();
      scratchProject.resolve(project("scratch", "/scratch"));
      await expect(opening).resolves.toBeNull();
      expect(handleNewThread).not.toHaveBeenCalled();
    },
  );

  it("tells the new thread handler when the plugin is disposed", async () => {
    using plugin = await activatePlugin(["routing"]);
    const handleNewThread = listenForDrafts();
    await plugin.host.threads.openDraft();
    const isActive = handleNewThread.mock.calls[0]?.[1]?.isActive;
    expect(isActive?.()).toBe(true);
    plugin[Symbol.dispose]();
    expect(isActive?.()).toBe(false);
  });

  it.each([
    ["/foo/bar", "bar"],
    ["/foo/bar/", "bar"],
    ["/foo/bar/sub", "bar"],
    ["/foo/bar/nested/src", "nested"],
    ["/foo/bar2", "foo"],
    ["/foo/archived/src", "foo"],
    ["/foo/remote/src", "foo"],
    ["c:/Work/App/src", "windows"],
    ["/elsewhere", "scratch"],
    [undefined, "scratch"],
  ])("opens cwd %s in project %s", async (cwd, projectId) => {
    using plugin = await activatePlugin(["actions"]);
    const handleNewThread = listenForDrafts({
      readProjects: () => [
        project("foo", "/foo"),
        project("bar", "/foo/bar/"),
        project("nested", "/foo/bar/nested"),
        project("archived", "/foo/archived", { archivedAt: "2026-01-01T00:00:00.000Z" }),
        project("remote", "/foo/remote", { environmentId: otherEnvironmentId }),
        project("windows", "C:\\work\\app"),
      ],
    });
    await expect(
      plugin.host.threads.openDraft({ prompt: "Plan", ...(cwd && { cwd }) }),
    ).resolves.toEqual(openedResult);
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(
      { environmentId, projectId },
      { prompt: "Plan", ...pinned },
    );
  });

  it.each<[string, Partial<PluginOpenDraftContext> | null, EnvironmentId?]>([
    ["nothing is listening", null],
    ["the app shows another environment", {}, otherEnvironmentId],
    ["the new thread was abandoned", { handleNewThread: async () => null }],
    [
      "the environment offers no scratch project",
      {
        scratch: {
          scratchWorkspaceRootFor: () => null,
          openScratchProject: () => Promise.reject(new Error("unavailable")),
        },
      },
    ],
    [
      "the scratch project fails to open",
      {
        scratch: {
          scratchWorkspaceRootFor: () => "/scratch",
          openScratchProject: async () => null,
        },
      },
    ],
  ])("resolves to null when %s", async (_reason, context, shownEnvironmentId) => {
    using plugin = await activatePlugin(["routing"]);
    if (context) listenForDrafts(context, shownEnvironmentId);
    await expect(plugin.host.threads.openDraft()).resolves.toBeNull();
  });

  it("rejects without permission and after disposal", async () => {
    const handleNewThread = listenForDrafts();
    using denied = await activatePlugin(["ui"]);
    await expect(denied.host.threads.openDraft()).rejects.toThrow("permission");
    const disposed = await activatePlugin(["routing"]);
    disposed[Symbol.dispose]();
    await expect(disposed.host.threads.openDraft()).rejects.toThrow("after plugin activation");
    expect(handleNewThread).not.toHaveBeenCalled();
  });
});
