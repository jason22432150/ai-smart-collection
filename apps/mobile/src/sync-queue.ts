/** Platform-independent durable queue drain. Store updates are isolated from HTTP errors. */
export interface QueuedRow { id: string; originalUrl: string; }
export interface QueueStore {
  listQueued(): Promise<QueuedRow[]>;
  markSynced(id: string, remoteId: string): Promise<void>;
  markFailed(id: string, message: string): Promise<void>;
}
export interface DrainResult { done: number; failed: number; }
export async function drainPendingQueue(
  store: QueueStore,
  deliver: (row: QueuedRow) => Promise<string>,
): Promise<DrainResult> {
  const queued = await store.listQueued();
  let done = 0, failed = 0;
  for (const row of queued) {
    let remoteId: string;
    try {
      remoteId = await deliver(row);
      if (typeof remoteId !== 'string' || !remoteId) throw new Error('API 回應缺少收藏識別碼');
    } catch (error) {
      // Transport error: the entry must remain QUEUED for later retry.
      await store.markFailed(row.id, String(error));
      failed++;
      continue;
    }
    // Local SQLite failure is NOT a network failure: propagate without
    // incorrectly marking transport failure; backend URL dedupe protects retry.
    await store.markSynced(row.id, remoteId);
    done++;
  }
  return { done, failed };
}
