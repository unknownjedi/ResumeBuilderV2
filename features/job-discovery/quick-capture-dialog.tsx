"use client";

import * as React from "react";
import { Bookmark, ClipboardCopy } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { buildCaptureBookmarklet } from "./capture";

export interface QuickCaptureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Shows a draggable bookmarklet that opens this local app with the current
 * job URL and title prefilled. The pasted job description is still required.
 */
export function QuickCaptureDialog({ open, onOpenChange }: QuickCaptureDialogProps) {
  const { toast } = useToast();
  const [origin, setOrigin] = React.useState("");
  const bookmarklet = origin ? buildCaptureBookmarklet(origin) : "";

  React.useEffect(() => {
    queueMicrotask(() => {
      if (typeof window !== "undefined") {
        setOrigin(window.location.origin);
      }
    });
  }, []);

  const handleCopy = async () => {
    if (!bookmarklet) return;
    try {
      await navigator.clipboard.writeText(bookmarklet);
      toast({
        title: "Bookmarklet copied",
        description: "Paste it as a bookmark URL, then click it on any job page.",
        tone: "accent",
      });
    } catch {
      toast({
        title: "Could not copy automatically",
        description: "Drag the button to your bookmarks bar instead.",
        tone: "warning",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Quick capture bookmarklet
          </DialogTitle>
          <DialogDescription>
            Drag the button below to your bookmarks bar. On any job page, click it
            to open Discover with the URL and title prefilled. LinkedIn and Naukri
            are never scraped — paste the job description text to save the job.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <a
            href={bookmarklet || "#"}
            draggable
            onClick={(event) => event.preventDefault()}
            className="inline-flex h-9 cursor-grab items-center gap-2 rounded-[6px] border border-[var(--accent)] bg-[var(--accent-soft)] px-3 text-[13px] font-semibold text-[var(--accent)] active:cursor-grabbing"
          >
            <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
            Capture job to Job Copilot
          </a>

          <div className="space-y-1">
            <label
              htmlFor="capture-bookmarklet-url"
              className="block text-[12px] font-medium text-[var(--text-secondary)]"
            >
              Bookmark URL
            </label>
            <Input
              id="capture-bookmarklet-url"
              readOnly
              value={bookmarklet}
              className="font-data text-[11px]"
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>

          <ol className="list-decimal space-y-1 pl-4 text-[12px] text-[var(--text-secondary)]">
            <li>Drag the button to your browser&apos;s bookmarks bar.</li>
            <li>Open a job posting on any site and click the bookmark.</li>
            <li>Paste the job description in the prefilled import dialog.</li>
          </ol>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => void handleCopy()}>
            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy bookmarklet
          </Button>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
