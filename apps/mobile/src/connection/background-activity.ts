import { builtinContextLayer, builtinLifecycleLayer } from "@t3tools/shared/pluginKernel";
import * as Layer from "effect/Layer";
import { BackgroundActivity } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import { AppState } from "react-native";

import * as MobileStorage from "../persistence/mobile-storage";

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "mobile",
  clientId: MobileStorage.MobileStorage.pipe(
    Effect.flatMap((storage) => storage.loadOrCreateAgentAwarenessDeviceId),
    Effect.map((deviceId) => `mobile-${deviceId}`),
    Effect.orElseSucceed(() => "ephemeral-mobile-client"),
  ),
  appState: {
    current: () => AppState.currentState,
    onChange: (listener) => {
      const subscription = AppState.addEventListener("change", listener);
      return () => subscription.remove();
    },
  },
});

export const layerObserver = builtinContextLayer(
  "t3.mobile.background-activity",
  Layer.build(activity.layerObserver),
);
export const layerReporter = builtinLifecycleLayer(
  "t3.mobile.background-activity",
  "native.lifecycle.background-activity",
  Layer.build(activity.layerReporter),
);
