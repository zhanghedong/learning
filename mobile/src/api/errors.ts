export class ApiError extends Error {
  status: number; code: string; data: unknown;
  constructor(status: number, code: string, message: string, data?: unknown) {
    super(message); this.status = status; this.code = code; this.data = data;
  }
}
