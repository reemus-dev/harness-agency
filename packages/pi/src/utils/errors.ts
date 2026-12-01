export function errorMessage(error: unknown): string {
  const seen = new WeakSet<object>();

  const stringify = (value: unknown): string => {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  };

  const read = (value: unknown): string => {
    if (value instanceof Error) return value.message || read(value.cause);
    if (typeof value === "string") return value;
    if (value === null || value === undefined) {
      return "Unknown error without message";
    }
    if (typeof value !== "object") return stringify(value);
    if (seen.has(value)) return stringify(value);
    seen.add(value);

    const err = value as Record<string, unknown>;
    const message = err.message ?? err.msg;
    if (message !== null && message !== undefined && message !== "") {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      return String(message);
    }
    if ("error" in err) return read(err.error);
    if ("err" in err) return read(err.err);
    if ("cause" in err) return read(err.cause);

    return stringify(err);
  };

  return read(error);
}

type NodeSystemError = Error & {
  code: string;
  errno: number;
};

export function isNodeSystemError(err: unknown): err is NodeSystemError {
  return err instanceof Error && "code" in err && "errno" in err;
}
