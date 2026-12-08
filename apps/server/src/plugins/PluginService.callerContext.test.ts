import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ProviderDriverCatalogLive } from "../provider/ProviderDriverCatalog.ts";
import * as PluginCatalog from "./PluginCatalog.ts";
import * as PluginKernel from "./PluginKernel.ts";
import * as PluginService from "./PluginService.ts";

const id = "test.caller-context";
const layerFixture = Layer.effectDiscard(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(stateDir, "plugins", id);
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFileString(
      path.join(directory, "plugin.json"),
      JSON.stringify({
        id,
        apiVersion: 1,
        name: "Caller context test",
        version: "1.0.0",
        entries: { server: "server.js" },
      }),
    );
    yield* fs.writeFileString(
      path.join(directory, "server.js"),
      `export function activate({ commands, Schema }) {
        let decodeCount = 0;
        commands.register("owner", {
          access: "owner-ui",
          input: Schema.String.check(Schema.makeFilter(() => {
            decodeCount += 1;
            return true;
          })),
          run: (input) => ({ input, decodeCount }),
        });
        commands.register("authenticated", { run: (input) => input });
        commands.register("any", { access: "any", run: (input) => input });
        commands.register("context", { run: (input, context) => ({ input, context }) });
      }`,
    );
    yield* fs.writeFileString(
      path.join(stateDir, "plugins-state.json"),
      JSON.stringify({ [id]: true }),
    );
  }),
).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-plugin-caller-context-" }),
  ),
);

const layer = PluginService.layer.pipe(
  Layer.provide(Layer.mergeAll(PluginCatalog.layer, ProviderDriverCatalogLive)),
  Layer.provide(layerFixture),
  Layer.provide(Layer.mergeAll(PluginKernel.layer, NodeServices.layer, NodeCrypto.layer)),
);

const owner = { source: "ws-client", role: "owner" } as const;
const guest = { source: "ws-client", role: "guest" } as const;
const agent = { source: "mcp", role: "agent" } as const;
const unknownClient = { source: "ws-client", role: "unknown" } as const;

it.layer(layer)("PluginService caller context", (it) => {
  it.effect("requires owner UI access before decoding input", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginService.PluginService;
      const secret = "private plugin input";
      const request = { id, method: "owner", input: secret };
      for (const caller of [agent, guest, undefined]) {
        const error = yield* plugins.invoke(request, undefined, caller).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "PluginError",
          id,
          message: "Plugin command requires owner UI access.",
        });
        expect(JSON.stringify(error)).not.toContain(secret);
      }
      const permitted = yield* plugins.invoke({ ...request, input: "hello" }, undefined, owner);
      expect(permitted.output).toEqual({ input: "hello", decodeCount: 1 });
    }),
  );

  it.effect("defaults to authenticated access and allows internal calls", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginService.PluginService;
      const request = { id, method: "authenticated", input: "hello" };
      for (const caller of [owner, guest, agent, undefined]) {
        expect(yield* plugins.invoke(request, undefined, caller)).toEqual({ output: "hello" });
      }
      const error = yield* plugins.invoke(request, undefined, unknownClient).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PluginError",
        id,
        message: "Plugin command requires an authenticated caller.",
      });
    }),
  );

  it.effect("allows callers with any role when access is any", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginService.PluginService;
      const request = { id, method: "any", input: "hello" };
      for (const caller of [owner, guest, agent, undefined, unknownClient]) {
        expect(yield* plugins.invoke(request, undefined, caller)).toEqual({ output: "hello" });
      }
    }),
  );

  it.effect("passes caller context to the command with the input", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginService.PluginService;
      const caller = {
        ...owner,
        principalId: "principal-1",
        connectionId: "connection-1",
        threadId: ThreadId.make("thread-1"),
      };
      const request = { id, method: "context", input: "hello" };
      expect(yield* plugins.invoke(request, undefined, caller)).toEqual({
        output: { input: "hello", context: caller },
      });
      expect(yield* plugins.invoke(request)).toEqual({
        output: { input: "hello", context: { source: "internal", role: "unknown" } },
      });
    }),
  );
});
