import { z } from "zod";
import type { LlmProviderId } from "./providers";

export interface UserApiKeys {
  parallel?: string | undefined;
  gemini?: string | undefined;
  nvidia?: string | undefined;
  groq?: string | undefined;
  openrouter?: string | undefined;
  opencode?: string | undefined;
  mistral?: string | undefined;
  zai?: string | undefined;
  sambanova?: string | undefined;
  cloudflareToken?: string | undefined;
  cloudflareAccountId?: string | undefined;
}

export const userApiKeysSchema = z
  .object({
    parallel: z.string().trim().max(300).optional(),
    gemini: z.string().trim().max(300).optional(),
    nvidia: z.string().trim().max(300).optional(),
    groq: z.string().trim().max(300).optional(),
    openrouter: z.string().trim().max(300).optional(),
    opencode: z.string().trim().max(300).optional(),
    mistral: z.string().trim().max(300).optional(),
    zai: z.string().trim().max(300).optional(),
    sambanova: z.string().trim().max(300).optional(),
    cloudflareToken: z.string().trim().max(300).optional(),
    cloudflareAccountId: z.string().trim().max(120).optional(),
  })
  .optional();

const USER_KEYS_STORAGE_PREFIX = "racha_user_api_keys_v1_";

function storageKey(userId?: string | null): string {
  return `${USER_KEYS_STORAGE_PREFIX}${userId || "guest"}`;
}

export function sanitizeUserApiKeys(raw: Partial<UserApiKeys> | null | undefined): UserApiKeys {
  if (!raw) return {};
  const clean: UserApiKeys = {};
  const fields: Array<keyof UserApiKeys> = [
    "parallel",
    "gemini",
    "nvidia",
    "groq",
    "openrouter",
    "opencode",
    "mistral",
    "zai",
    "sambanova",
    "cloudflareToken",
    "cloudflareAccountId",
  ];
  for (const field of fields) {
    const val = typeof raw[field] === "string" ? raw[field]!.trim().slice(0, 300) : "";
    if (val) {
      clean[field] = val;
    }
  }
  return clean;
}

export function getStoredUserApiKeys(userId?: string | null): UserApiKeys {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return {};
    return sanitizeUserApiKeys(JSON.parse(raw) as Partial<UserApiKeys>);
  } catch {
    return {};
  }
}

export function saveStoredUserApiKeys(
  keys: Partial<UserApiKeys>,
  userId?: string | null,
): UserApiKeys {
  const clean = sanitizeUserApiKeys(keys);
  if (typeof window !== "undefined") {
    try {
      if (Object.keys(clean).length === 0) {
        window.localStorage.removeItem(storageKey(userId));
      } else {
        window.localStorage.setItem(storageKey(userId), JSON.stringify(clean));
      }
    } catch {
      // ignore storage quota errors
    }
  }
  return clean;
}

export function clearStoredUserApiKeys(userId?: string | null): UserApiKeys {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(storageKey(userId));
    } catch {
      // ignore
    }
  }
  return {};
}

export function hasUserProviderKey(keys: UserApiKeys, provider: LlmProviderId): boolean {
  if (provider === "cloudflare") {
    return Boolean(keys.cloudflareToken?.trim() && keys.cloudflareAccountId?.trim());
  }
  return Boolean(keys[provider]?.trim());
}

export const PROVIDER_KEY_URLS: Record<LlmProviderId | "parallel", string> = {
  parallel: "https://platform.parallel.ai",
  gemini: "https://aistudio.google.com/apikey",
  nvidia: "https://build.nvidia.com",
  groq: "https://console.groq.com/keys",
  openrouter: "https://openrouter.ai/keys",
  opencode: "https://opencode.ai",
  mistral: "https://console.mistral.ai/api-keys",
  zai: "https://z.ai",
  sambanova: "https://cloud.sambanova.ai",
  cloudflare: "https://dash.cloudflare.com",
};
