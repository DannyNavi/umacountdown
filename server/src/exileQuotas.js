export const DEFAULT_QUOTAS = {
  795535395: 30_000_000,
  288603646: 30_000_000,
  702265397: 22_000_000,
  294758991: 20_000_000,
};

export function validQuotas(value) {
  return value && typeof value === "object"
    && Object.keys(value).length === Object.keys(DEFAULT_QUOTAS).length
    && Object.keys(DEFAULT_QUOTAS).every((id) =>
      Number.isSafeInteger(value[id]) && value[id] >= 0 && value[id] <= 1_000_000_000);
}

export async function readQuotas(env) {
  const saved = await env?.OSHI_WARS_KV?.get("exile_quotas", "json");
  return validQuotas(saved) ? saved : { ...DEFAULT_QUOTAS };
}
