import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { pluginAssetRouteLayer, pluginHttpRouteLayer } from "./http.ts";
import { PluginService } from "./PluginService.ts";

it.effect(
  "serves active plugin assets as JavaScript and requires an operator for extension routes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plugin-http-" });
      const asset = path.join(directory, "index.mjs");
      yield* fs.writeFileString(asset, "export const active = true;");

      const layer = Layer.mergeAll(pluginAssetRouteLayer, pluginHttpRouteLayer).pipe(
        Layer.provideMerge(
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            authenticateHttpRequest: (request) =>
              Effect.succeed({
                sessionId: AuthSessionId.make("plugin-http-test"),
                subject: "plugin-http-test",
                method: "bearer-access-token",
                scopes:
                  request.headers.authorization === "Bearer fixture-operator"
                    ? [AuthOrchestrationOperateScope]
                    : [AuthOrchestrationReadScope],
              }),
          }),
        ),
        Layer.provideMerge(
          Layer.mock(PluginService)({
            resolveAsset: (id, revision, token, entry) =>
              Effect.succeed(
                id === "fixture" &&
                  revision === 1 &&
                  token === "asset-token" &&
                  entry === "index.mjs"
                  ? asset
                  : undefined,
              ),
            handleHttp: (id, method, route) =>
              Effect.succeed(HttpServerResponse.jsonUnsafe({ id, method, route })),
          }),
        ),
        Layer.provideMerge(NodeHttpPlatform.layer),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const fixtureOrigin = "https://host.example.test";
      const response = yield* Effect.promise(() =>
        handler(new Request(fixtureOrigin + "/api/plugins/assets/fixture/1/asset-token/index.mjs")),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/javascript");
      expect(yield* Effect.promise(() => response.text())).toBe("export const active = true;");
      const gone = yield* Effect.promise(() =>
        handler(new Request(fixtureOrigin + "/api/plugins/assets/fixture/2/asset-token/index.mjs")),
      );
      expect(gone.status).toBe(404);
      const extension = fixtureOrigin + "/api/extensions/fixture/status";
      const denied = yield* Effect.promise(() => handler(new Request(extension)));
      expect(denied.status).toBe(403);
      const allowed = yield* Effect.promise(() =>
        handler(new Request(extension, { headers: { authorization: "Bearer fixture-operator" } })),
      );
      expect(allowed.status).toBe(200);
      const reply: unknown = yield* Effect.promise(() => allowed.json());
      expect(reply).toEqual({ id: "fixture", method: "GET", route: "/status" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
