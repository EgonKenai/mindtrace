import "server-only";
import { preciseInstantSchema, type PreciseInstant } from "../contracts/shared";
import { PostgresError } from "./errors";

export function instantToColumns(value: PreciseInstant): {
  seconds: string;
  nanoseconds: number;
} {
  const parsed = preciseInstantSchema.safeParse(value);
  if (!parsed.success) throw new PostgresError("invalid_data");
  return {
    seconds: String(parsed.data.seconds),
    nanoseconds: parsed.data.nanoseconds,
  };
}

export function instantFromColumns(
  seconds: unknown,
  nanoseconds: unknown,
): PreciseInstant {
  if (
    typeof seconds !== "string" ||
    !/^-?(0|[1-9]\d*)$/.test(seconds) ||
    typeof nanoseconds !== "number"
  )
    throw new PostgresError("invalid_data");
  const result = preciseInstantSchema.safeParse({
    seconds: Number(seconds),
    nanoseconds,
  });
  if (!result.success) throw new PostgresError("invalid_data");
  return result.data;
}

// Exact timestamptz conversion only; the canonical columns retain arbitrary nanoseconds.
export function instantToTimestamp(value: PreciseInstant): string {
  const columns = instantToColumns(value);
  if (columns.nanoseconds % 1000 !== 0) throw new PostgresError("invalid_data");
  const date = new Date(Number(columns.seconds) * 1000).toISOString();
  return `${date.slice(0, 19)}.${String(columns.nanoseconds / 1000).padStart(6, "0")}Z`;
}

export function instantFromTimestamp(value: unknown): PreciseInstant {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00(?::00)?)$/.test(
      value,
    )
  )
    throw new PostgresError("invalid_data");
  const base = `${value.slice(0, 10)}T${value.slice(11, 19)}`;
  const milliseconds = Date.parse(`${base}.000Z`);
  if (
    !Number.isFinite(milliseconds) ||
    new Date(milliseconds).toISOString().slice(0, 19) !== base
  )
    throw new PostgresError("invalid_data");
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? "";
  return instantFromColumns(
    String(milliseconds / 1000),
    Number(fraction.padEnd(9, "0")),
  );
}
