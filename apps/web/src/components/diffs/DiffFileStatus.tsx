import { useGT } from "gt-react";
import { InfoIcon, RotateCwIcon } from "lucide-react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { definePluginComponent } from "~/plugins/features";

function PluginOriginalDiffFileStatus({ error, retry }: { error: boolean; retry: () => void }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={error ? gt`Retry loading diff` : gt`Partial diff preview`}
          onClick={(event) => {
            event.stopPropagation();
            if (error) retry();
          }}
        />
      }
      label={
        error
          ? gt`Retry loading diff`
          : gt`This file is too large to show in full. Counts include all changes.`
      }
    >
      {error ? <RotateCwIcon className="size-3" /> : <InfoIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}
export const DiffFileStatus = definePluginComponent(
  "component:components/diffs/DiffFileStatus/DiffFileStatus",
  PluginOriginalDiffFileStatus,
);
