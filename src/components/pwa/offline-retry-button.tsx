"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function OfflineRetryButton() {
  return (
    <Button type="button" onClick={() => window.location.reload()}>
      <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
      Retry connection
    </Button>
  );
}
