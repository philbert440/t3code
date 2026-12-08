import type { StaticScreenProps } from "@react-navigation/native";
import { AddProjectLocalFolderScreen, type WorkspaceFolderTarget } from "./AddProjectScreen";
import { defineNativePluginFeature } from "../../plugins/features";

type AddProjectLocalRouteParams = {
  readonly environmentId?: string | string[];
};

function BuiltinAddProjectLocalRoute({
  route,
}: StaticScreenProps<AddProjectLocalRouteParams | undefined>) {
  return <AddProjectLocalFolderScreen {...(route.params ?? {})} />;
}
export const AddProjectLocalRoute = defineNativePluginFeature(
  "native.features.projects.add-project-local-route",
  BuiltinAddProjectLocalRoute,
);

export function ThreadWorkspaceFolderRoute({ route }: StaticScreenProps<WorkspaceFolderTarget>) {
  return <AddProjectLocalFolderScreen workspace={route.params} />;
}
