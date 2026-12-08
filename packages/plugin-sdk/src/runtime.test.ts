// @effect-diagnostics nodeBuiltinImport:off - The fixture imports the compiled entry from a disposable directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { compilePluginEntries } from "@t3tools/shared/pluginCompiler";
import { installPluginRuntime, pluginModuleExports } from "@t3tools/shared/pluginRuntime";
import { expect, it } from "vite-plus/test";

import { definePlugin } from "./index.ts";

it("compiles a server entry against the SDK registered by the host", async () => {
  await using directory = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-plugin-sdk-"),
  );
  await NodeFSP.writeFile(
    NodePath.join(directory.path, "server.ts"),
    'import { definePlugin } from "@t3tools/plugin-sdk"; export default definePlugin({ name: "fixture" });',
  );

  const key = "t3.plugin-sdk.test";
  const modules = { "@t3tools/plugin-sdk": { definePlugin } };
  const dispose = installPluginRuntime(key, modules);
  try {
    const compiled = await compilePluginEntries({
      directory: directory.path,
      entries: { server: "server.ts" },
      hostRuntimeKeys: { server: key, web: key },
      hostModules: { server: pluginModuleExports(modules), web: {} },
    });
    const entry = compiled.entries.server;
    if (entry === undefined) throw new Error("Expected a compiled server entry");
    const entryUrl = NodeURL.pathToFileURL(NodePath.join(directory.path, entry)).href;
    const result: unknown = await import(/* @vite-ignore */ entryUrl);
    expect(result).toMatchObject({ default: { name: "fixture" } });
    expect(compiled.compiledFiles).toEqual([{ surface: "server", bytes: expect.any(Uint8Array) }]);
  } finally {
    dispose();
  }
  expect(Reflect.has(globalThis, Symbol.for(key))).toBe(false);
});
