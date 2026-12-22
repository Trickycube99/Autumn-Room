import { NextResponse } from "next/server";
import { IdempotencyError } from "@/server/services/idempotency";

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403 | 429,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly metadata?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof AuthError) {
    const headers: Record<string, string> = {};
    if (err.retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(err.retryAfterSeconds);
    }
    return NextResponse.json(
      { code: err.code, message: err.message },
      { status: err.status, headers },
    );
  }

  if (err instanceof IdempotencyError) {
    return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
  }

  if (err instanceof AppError) {
    return NextResponse.json(
      { code: err.code, message: err.message, ...(err.metadata ?? {}) },
      { status: err.status },
    );
  }

  return NextResponse.json(
    { code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    { status: 500 },
  );
}
