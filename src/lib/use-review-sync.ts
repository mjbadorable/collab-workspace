import { useCallback, useEffect, useRef, useState } from "react";
import { ensureCloudProject } from "./cloud-projects";
import {
  CloudReviewsMissingError,
  deleteCloudReview,
  fetchCloudReviews,
  isCloudReviewsUnavailable,
  loadSeenIds,
  mergeReviews,
  pruneCloudReviews,
  reviewFingerprint,
  saveSeenIds,
  upsertCloudReview,
} from "./cloud-code-reviews";
import { loadReviews, MAX_SAVED_REVIEWS, replaceReviews, type CodeReviewReport } from "./code-review";
import type { StorageTarget } from "./storage-target";

export type ReviewSyncStatus = "local" | "syncing" | "synced" | "needs-setup" | "error";

type SyncState = { workspaceId: string; status: ReviewSyncStatus; error: string | null };

// Keeps a project's saved reviews in step with Supabase while signed in. The browser copy is always written first by
// the caller; this only mirrors it. Cloud work runs one task at a time, so two quick changes cannot land out of order.
export function useReviewSync(projectId: string, target: StorageTarget, onMerged: (reviews: CodeReviewReport[]) => void) {
  const workspaceId = target.mode === "cloud" ? target.workspaceId : null;
  const [sync, setSync] = useState<SyncState | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const onMergedRef = useRef(onMerged);
  useEffect(() => {
    onMergedRef.current = onMerged;
  });

  const enqueue = useCallback(
    (task: (projectUuid: string) => Promise<void>) => {
      if (!workspaceId) return;
      const report = (status: ReviewSyncStatus, error: string | null = null) => setSync({ workspaceId, status, error });
      queue.current = queue.current.then(async () => {
        if (isCloudReviewsUnavailable()) return report("needs-setup");
        try {
          await task(await ensureCloudProject(workspaceId, projectId));
          report("synced");
        } catch (err) {
          if (err instanceof CloudReviewsMissingError) report("needs-setup");
          else report("error", err instanceof Error ? err.message : "Cloud sync failed.");
        }
      });
    },
    [workspaceId, projectId]
  );

  // On sign-in (or opening the page signed in): merge the cloud copy in, then upload whatever the cloud lacks or has
  // older, and trim the cloud to the newest reviews.
  useEffect(() => {
    let cancelled = false;
    enqueue(async (projectUuid) => {
      const cloud = await fetchCloudReviews(projectUuid);
      if (cancelled) return;
      const seen = loadSeenIds(projectUuid);
      const merged = replaceReviews(projectId, mergeReviews(loadReviews(projectId), cloud, seen));
      onMergedRef.current(merged);
      const inCloud = new Map(cloud.map((r) => [r.id, reviewFingerprint(r)]));
      for (const review of merged) {
        if (inCloud.get(review.id) !== reviewFingerprint(review)) await upsertCloudReview(projectUuid, review);
      }
      saveSeenIds(projectUuid, [...seen, ...merged.map((r) => r.id)]);
      if (merged.length === MAX_SAVED_REVIEWS) await pruneCloudReviews(projectUuid, merged[merged.length - 1].createdAt);
    });
    return () => {
      cancelled = true;
    };
  }, [enqueue, projectId]);

  // Sends the browser's current copy of one review (read when the task runs, so it is always the latest).
  const mirror = useCallback(
    (reviewId: string) =>
      enqueue(async (projectUuid) => {
        const review = loadReviews(projectId).find((r) => r.id === reviewId);
        if (!review) return;
        await upsertCloudReview(projectUuid, review);
        saveSeenIds(projectUuid, [...loadSeenIds(projectUuid), review.id]);
      }),
    [enqueue, projectId]
  );

  const remove = useCallback((reviewIds: string[]) => enqueue((projectUuid) => deleteCloudReview(projectUuid, reviewIds)), [enqueue]);

  const status: ReviewSyncStatus = !workspaceId
    ? target.mode === "loading"
      ? "syncing"
      : "local"
    : sync?.workspaceId === workspaceId
      ? sync.status
      : "syncing";
  return { status, error: sync?.workspaceId === workspaceId ? sync.error : null, mirror, remove, cloud: workspaceId !== null };
}
