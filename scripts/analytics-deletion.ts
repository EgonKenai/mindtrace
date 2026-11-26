import { z } from "zod";

// No default transport, fetch, credentials, or live mode. Operators must use an
// independently approved admin environment for real operations.
export type MockTransport = (
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) => Promise<unknown>;
const previewSchema = z.object({ count: z.number().int().nonnegative() });
const requestSchema = z.object({ id: z.uuid(), status: z.string() });
export function deletionScope(input: unknown) {
  const id = z
    .string()
    .regex(/^mtph1_[a-f0-9]{64}$/)
    .parse(input);
  return {
    project: "364088",
    distinctId: id,
    query: `SELECT uuid FROM events WHERE distinct_id = '${id}'`,
    confirmation: `DELETE 364088 ${id}`,
  };
}
export class MockDeletionOperation {
  private previewCount: number | undefined;
  private requestId: string | undefined;
  private submissionId = crypto.randomUUID();
  private submitted = false;
  private scope: Awaited<ReturnType<typeof deletionScope>>;
  private transport: MockTransport;
  constructor(
    scope: Awaited<ReturnType<typeof deletionScope>>,
    transport: MockTransport,
  ) {
    this.scope = deletionScope(scope.distinctId);
    this.transport = transport;
  }

  async preview() {
    const result = previewSchema.parse(
      await this.transport(
        "POST",
        "/api/projects/364088/data_deletion_requests/preview/",
        { query: this.scope.query },
      ),
    );
    this.previewCount = result.count;
    return { mode: "mock", scope: this.scope, count: result.count };
  }
  async submit(confirmation: string) {
    if (
      this.previewCount === undefined ||
      this.previewCount === 0 ||
      confirmation !== this.scope.confirmation ||
      this.submitted
    )
      throw new Error("DELETION_CONFIRMATION_REQUIRED");
    // Consume confirmation before request: an ambiguous timeout must not auto-resubmit.
    this.submitted = true;
    const result = requestSchema.parse(
      await this.transport(
        "POST",
        "/api/projects/364088/data_deletion_requests/",
        { query: this.scope.query, submission_id: this.submissionId },
      ),
    );
    this.requestId = result.id;
    return { state: "submitted", requestId: result.id, completed: false };
  }
  async status() {
    if (!this.requestId) throw new Error("NO_SUBMITTED_REQUEST");
    const result = requestSchema.parse(
      await this.transport(
        "GET",
        `/api/projects/364088/data_deletion_requests/${this.requestId}/`,
      ),
    );
    if (result.id !== this.requestId) throw new Error("STATUS_SCOPE_MISMATCH");
    // API reference does not establish a terminal-status verification contract.
    // Even a 'completed' response needs operator confirmation + exact query check.
    return {
      state: ["draft", "pending", "processing", "completed", "failed"].includes(
        result.status,
      )
        ? result.status
        : "unrecognized",
      completed: false,
      requiresOperatorVerification: true,
    };
  }
}
