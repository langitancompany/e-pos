// lib/pos/offline/network.ts
// Membedakan "server tidak terjangkau" dari "server menolak". Hanya yang pertama boleh
// membuat penjualan masuk antrean offline; penolakan server (stok, harga, izin) tetap
// ditampilkan ke kasir apa adanya.

const NETWORK_MESSAGE_PATTERNS = [
  /failed to fetch/i, // Chrome, Edge
  /networkerror/i, // Firefox
  /load failed/i, // Safari
  /network request failed/i,
  /fetch failed/i, // Node / undici
  /network ?error/i,
  /err_internet_disconnected/i,
  /err_network/i,
  /aborted/i,
  /timed? ?out/i,
];

// 502/503/504 = server Supabase (atau proxy di depannya) tidak bisa dihubungi.
const UNREACHABLE_STATUS = new Set([0, 502, 503, 504]);

function readField(err: unknown, field: string): unknown {
  if (!err || typeof err !== "object") return undefined;
  return (err as Record<string, unknown>)[field];
}

export function isNetworkError(err: unknown, status?: number): boolean {
  if (status !== undefined && UNREACHABLE_STATUS.has(status)) return true;
  if (!err) return false;

  const name = readField(err, "name");
  if (name === "AbortError" || name === "TimeoutError" || name === "AuthRetryableFetchError") {
    return true;
  }

  const errStatus = readField(err, "status");
  if (typeof errStatus === "number" && UNREACHABLE_STATUS.has(errStatus)) return true;

  const message =
    typeof err === "string"
      ? err
      : [readField(err, "message"), readField(err, "details")]
          .filter((v): v is string => typeof v === "string")
          .join(" ");
  if (!message) return false;

  // Error PostgREST/Postgres punya kode (mis. P0001, 23505, PGRST202): server menjawab.
  const code = readField(err, "code");
  if (typeof code === "string" && code.length > 0) return false;

  return NETWORK_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/** RPC belum ada di database (migration belum dijalankan). */
export function isMissingRpcError(err: unknown, rpcName: string): boolean {
  const code = readField(err, "code");
  if (code === "PGRST202") return true;
  const message = String(readField(err, "message") ?? "");
  if (!message.includes(rpcName)) return false;
  return code === "42883" || /could not find the function/i.test(message);
}

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  const message = readField(err, "message");
  return typeof message === "string" && message ? message : fallback;
}
