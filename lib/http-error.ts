import type { ErrorCode } from "./contract";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: ErrorCode,
    message: string,
    /** Extra fields added to the error body, such as the current scratchpad on a conflict. */
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
