import type { BaseEvent } from "@ag-ui/client";
import {
  InMemoryAgentRunner,
  type InMemoryAgentRunnerOptions,
  ɵGLOBAL_STORE,
} from "@copilotkit/runtime/v2";
import { Observable, type Subscription } from "rxjs";
import type { PersistedThread, ThreadStore } from "./sse-thread-store";

/**
 * The runtime's in-memory runner, with its conversations saved to the database.
 *
 * `OPENBOT_RUNTIME_MODE=sse` keeps every conversation in the server's memory, so a restart empties
 * them. This subclass keeps the runner's behaviour exactly (ownership, replay on connect, the local
 * thread endpoints) and adds two things around it:
 *
 *  - when a run finishes, the run's events and the conversation as it now stands are saved;
 *  - the first time a conversation is needed and is not in memory, it is read back and replayed into
 *    the runner's store, so the runner sees what it would have if it had never restarted.
 *
 * It reaches the runner's process-wide store, which the runtime exports with an internal `ɵ` prefix
 * and does not promise to keep. The runtime is pinned, and the tests here read a conversation back
 * through a fresh store, so an upgrade that changes it fails them.
 *
 * What it does not do: the runner's thread-list and message-read calls are synchronous, so they see
 * only the threads loaded at start-up (`preload`) or since. Opening, continuing and running on a
 * thread each load it first, so none of those is affected.
 */
export class PersistentAgentRunner extends InMemoryAgentRunner {
  private readonly loading = new Map<string, Promise<void>>();
  /** Runs already saved, by thread, so a run is written once. */
  private readonly saved = new Map<string, Set<string>>();

  constructor(
    private readonly threads: ThreadStore,
    options?: InMemoryAgentRunnerOptions & {
      log?: (event: Record<string, unknown>) => void;
    },
  ) {
    const { log, ...rest } = options ?? {};
    super(rest);
    this.report = log ?? ((event) => console.warn(JSON.stringify(event)));
  }

  private readonly report: (event: Record<string, unknown>) => void;

  /**
   * Load the most recently used conversations, so the synchronous reads can see them. A failure
   * (a database that is down, a migration not yet run) leaves the server starting empty, as it did
   * before conversations were kept, rather than not starting.
   */
  async preload(limit = 200): Promise<number> {
    try {
      const ids = await this.threads.recentThreadIds(limit);
      for (const id of ids) await this.ensureLoaded(id);
      return ids.length;
    } catch (error) {
      this.report({
        type: "sse-threads-preload-failed",
        error: error instanceof Error ? error.name : "unknown",
      });
      return 0;
    }
  }

  /** Read a conversation back into memory if it is not there. Safe to call concurrently. */
  ensureLoaded(threadId: string): Promise<void> {
    if (ɵGLOBAL_STORE.peek(threadId)) return Promise.resolve();
    const pending = this.loading.get(threadId);
    if (pending) return pending;
    const load = (async () => {
      try {
        const thread = await this.threads.load(threadId);
        // Loaded by someone else in the meantime, or never saved: nothing to replay.
        if (thread && !ɵGLOBAL_STORE.peek(threadId)) this.replay(thread);
      } catch (error) {
        // A conversation that cannot be read is treated as new. The run that asked still happens.
        this.report({
          type: "sse-thread-load-failed",
          error: error instanceof Error ? error.name : "unknown",
        });
      } finally {
        this.loading.delete(threadId);
      }
    })();
    this.loading.set(threadId, load);
    return load;
  }

  private replay(thread: PersistedThread): void {
    const store = ɵGLOBAL_STORE.getOrCreate(thread.threadId, thread.ownerId);
    const known = new Set<string>();
    thread.runs.forEach((run, index) => {
      known.add(run.runId);
      ɵGLOBAL_STORE.appendRun(thread.threadId, store, {
        threadId: thread.threadId,
        runId: run.runId,
        agentId: run.agentId,
        parentRunId: run.parentRunId,
        events: run.events as unknown as BaseEvent[],
        // The conversation is kept once, with the newest run: it is what the runner reads a thread's
        // messages from, and an older run's copy would only be overwritten.
        messages:
          index === thread.runs.length - 1 ? (thread.messages as never[]) : [],
        createdAt: run.createdAtMs,
      } as never);
    });
    this.saved.set(thread.threadId, known);
  }

  /** Save whatever the runner has finished on this thread that is not saved yet. */
  private async save(threadId: string): Promise<void> {
    try {
      const store = ɵGLOBAL_STORE.peek(threadId);
      if (!store) return;
      const known = this.saved.get(threadId) ?? new Set<string>();
      this.saved.set(threadId, known);
      for (const run of store.historicRuns) {
        if (known.has(run.runId)) continue;
        await this.threads.save({
          threadId,
          ownerId: store.ownerId,
          messages: store.messagesSnapshot as unknown as Record<
            string,
            unknown
          >[],
          run: {
            runId: run.runId,
            agentId: run.agentId,
            parentRunId: run.parentRunId ?? null,
            events: run.events as unknown as Record<string, unknown>[],
            createdAtMs: run.createdAt,
          },
        });
        known.add(run.runId);
      }
    } catch (error) {
      // The run happened and the person has their answer; only its being kept failed.
      this.report({
        type: "sse-thread-save-failed",
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  override run(request: Parameters<InMemoryAgentRunner["run"]>[0]) {
    return new Observable<BaseEvent>((subscriber) => {
      let cancelled = false;
      let inner: Subscription | undefined;
      void this.ensureLoaded(request.threadId).then(() => {
        if (cancelled) return;
        let stream: Observable<BaseEvent>;
        try {
          stream = super.run(request);
        } catch (error) {
          // The same refusals the runner gives, raised as an error on the stream.
          subscriber.error(error);
          return;
        }
        inner = stream.subscribe({
          next: (event) => subscriber.next(event),
          // A run that failed part way still has events worth keeping.
          error: (error) =>
            void this.save(request.threadId).then(() =>
              subscriber.error(error),
            ),
          complete: () =>
            void this.save(request.threadId).then(() => subscriber.complete()),
        });
      });
      return () => {
        cancelled = true;
        inner?.unsubscribe();
      };
    });
  }

  override connect(request: Parameters<InMemoryAgentRunner["connect"]>[0]) {
    return new Observable<BaseEvent>((subscriber) => {
      let cancelled = false;
      let inner: Subscription | undefined;
      void this.ensureLoaded(request.threadId).then(() => {
        if (cancelled) return;
        inner = super.connect(request).subscribe(subscriber);
      });
      return () => {
        cancelled = true;
        inner?.unsubscribe();
      };
    });
  }

  override clearThreads(
    scope?: Parameters<InMemoryAgentRunner["clearThreads"]>[0],
  ): void {
    const ids = this.listThreads(scope).map((thread) => thread.id);
    super.clearThreads(scope);
    for (const id of ids) {
      this.saved.delete(id);
      void this.threads
        .delete(id)
        .catch(() => this.report({ type: "sse-thread-delete-failed" }));
    }
  }
}
