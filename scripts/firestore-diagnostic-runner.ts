import { randomUUID } from "node:crypto";

export interface DiagnosticDocument {
  create(data: Record<string, string>): Promise<unknown>;
  get(): Promise<{ exists: boolean; data(): unknown }>;
  update(data: Record<string, string>): Promise<unknown>;
  delete(): Promise<unknown>;
}
export interface DiagnosticClient {
  doc(path: string): DiagnosticDocument;
}
export interface DiagnosticEvent {
  stage: string;
  testId: string;
  elapsedMs: number;
  errorCategory: string | null;
  statusCode: number | null;
}
const allowedCodes = new Set([3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 16]);
export function classifyFirestoreError(error: unknown) {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "number" &&
    allowedCodes.has(error.code)
      ? error.code
      : null;
  return {
    statusCode: code,
    errorCategory:
      code === 7
        ? "permission_denied"
        : code === 16
          ? "unauthenticated"
          : code === 4
            ? "deadline_exceeded"
            : code === 14
              ? "unavailable"
              : code === 8
                ? "resource_exhausted"
                : code === 6
                  ? "already_exists"
                  : "operation_failed",
  };
}

export async function runFirestoreDiagnostic(
  client: DiagnosticClient,
  log: (event: DiagnosticEvent) => void,
  limits = { stepMs: 5000, mainMs: 40000, cleanupMs: 20000 },
) {
  const started = performance.now();
  const testId = randomUUID();
  const marker = randomUUID();
  const mainDeadline = started + limits.mainMs;
  const pendingWrites = new Set<Promise<unknown>>();
  let uncertainWrite = false;
  let created = false;
  let passed = false;
  let cleaned = false;
  let lastStage = "initializing";
  function emit(stage: string, error: unknown = null) {
    const classified =
      error === null
        ? { errorCategory: null, statusCode: null }
        : classifyFirestoreError(error);
    try {
      log({
        stage,
        testId,
        elapsedMs: Math.max(0, Math.round(performance.now() - started)),
        ...classified,
      });
    } catch {
      /* Never attach raw errors or disrupt cleanup. */
    }
  }
  async function bounded<T>(
    operation: () => Promise<T>,
    deadline: number,
    mutation = false,
  ): Promise<T> {
    const remaining = Math.min(limits.stepMs, deadline - performance.now());
    if (remaining <= 0) throw { code: 4 };
    const promise = Promise.resolve().then(operation);
    if (mutation) {
      pendingWrites.add(promise);
      void promise.then(
        () => pendingWrites.delete(promise),
        () => {
          pendingWrites.delete(promise);
          uncertainWrite = true;
        },
      );
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject({ code: 4 }), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  let document: DiagnosticDocument | undefined;
  try {
    document = client.doc(`_mindtraceDiagnostics/${testId}`);
    lastStage = "creating";
    emit(lastStage);
    await bounded(
      async () => {
        await document!.create({ testId, marker, phase: "created" });
        created = true;
      },
      mainDeadline,
      true,
    );
    lastStage = "reading_created";
    emit(lastStage);
    const first = await bounded(() => document!.get(), mainDeadline);
    if (!matches(first, "created")) throw { code: 9 };
    lastStage = "updating";
    emit(lastStage);
    await bounded(
      () => document!.update({ phase: "updated" }),
      mainDeadline,
      true,
    );
    lastStage = "reading_updated";
    emit(lastStage);
    const second = await bounded(() => document!.get(), mainDeadline);
    if (!matches(second, "updated")) throw { code: 9 };
    passed = true;
  } catch (error) {
    emit(`${lastStage}_failed`, error);
  } finally {
    const cleanupDeadline = Math.min(
      started + limits.mainMs + limits.cleanupMs,
      performance.now() + limits.cleanupMs,
    );
    emit("cleanup_started");
    try {
      if (!document) throw { code: 9 };
      // Await known writes before delete; a local deadline does not cancel an RPC.
      if (pendingWrites.size) {
        try {
          await bounded(
            () => Promise.allSettled([...pendingWrites]),
            cleanupDeadline,
          );
        } catch {
          /* Continue best-effort cleanup, but do not claim certainty. */
        }
      }
      if (!created) {
        const ownership = await bounded(() => document!.get(), cleanupDeadline);
        if (ownership.exists && !matches(ownership)) throw { code: 9 };
        if (!ownership.exists) {
          cleaned = pendingWrites.size === 0 && !uncertainWrite;
        } else created = true;
      }
      if (created) {
        emit("deleting");
        await bounded(() => document!.delete(), cleanupDeadline, true);
        emit("verifying_absent");
        const final = await bounded(() => document!.get(), cleanupDeadline);
        cleaned = !final.exists && pendingWrites.size === 0 && !uncertainWrite;
      }
    } catch (error) {
      emit("cleanup_failed", error);
    }
    emit(cleaned ? "cleanup_confirmed" : "cleanup_unconfirmed");
  }
  emit(passed && cleaned ? "success" : "failed");
  return {
    passed: passed && cleaned,
    cleanup: cleaned ? "cleanup_confirmed" : "cleanup_unconfirmed",
    testId,
  };

  function matches(
    snapshot: { exists: boolean; data(): unknown },
    phase?: string,
  ) {
    if (!snapshot.exists) return false;
    const data = snapshot.data();
    return (
      typeof data === "object" &&
      data !== null &&
      "testId" in data &&
      data.testId === testId &&
      "marker" in data &&
      data.marker === marker &&
      (!phase || ("phase" in data && data.phase === phase))
    );
  }
}

export function createOfflineDiagnosticClient(): DiagnosticClient {
  const records = new Map<string, Record<string, string>>();
  return {
    doc(path) {
      return {
        async create(data) {
          if (records.has(path)) throw { code: 6 };
          records.set(path, { ...data });
        },
        async get() {
          return { exists: records.has(path), data: () => records.get(path) };
        },
        async update(data) {
          if (!records.has(path)) throw { code: 5 };
          records.set(path, { ...records.get(path), ...data });
        },
        async delete() {
          records.delete(path);
        },
      };
    },
  };
}
