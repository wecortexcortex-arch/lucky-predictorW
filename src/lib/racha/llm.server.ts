import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { LLM_PROVIDERS, type LlmProviderId } from "./providers";
import { hasUserProviderKey, type UserApiKeys } from "./user-keys";

export interface ProviderStatus {
  id: LlmProviderId;
  configured: boolean;
}

export function getProvidersAvailability(): ProviderStatus[] {
  return LLM_PROVIDERS.map((p) => {
    const configured = p.envVars.every((envName) => Boolean(process.env[envName]?.trim()));
    return { id: p.id, configured };
  });
}

export function pickFirstConfiguredProvider(
  preferred?: LlmProviderId,
  userKeys?: UserApiKeys,
): LlmProviderId | null {
  const availability = getProvidersAvailability();
  const isAvailable = (id: LlmProviderId) =>
    Boolean(userKeys && hasUserProviderKey(userKeys, id)) ||
    Boolean(availability.find((item) => item.id === id)?.configured);

  if (preferred && isAvailable(preferred)) {
    return preferred;
  }
  return LLM_PROVIDERS.find((p) => isAvailable(p.id))?.id ?? null;
}

export async function runStructuredJsonExtraction(params: {
  provider: LlmProviderId;
  model?: string | undefined;
  prompt: string;
  userKeys?: UserApiKeys | undefined;
}): Promise<string | null> {
  const meta = LLM_PROVIDERS.find((p) => p.id === params.provider);
  if (!meta) return null;
  const selectedModel = params.model?.trim() || meta.defaultModel;

  if (params.provider === "gemini") {
    const apiKey = params.userKeys?.gemini?.trim() || process.env["GEMINI_API_KEY"]?.trim();
    if (!apiKey) return null;
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
      const response = await ai.models.generateContent({
        model: selectedModel,
        contents: params.prompt,
        config: {
          responseMimeType: "application/json",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      return response.text?.trim() || null;
    } catch (err) {
      console.error("Gemini structured extraction error:", err);
      return null;
    }
  }

  if (params.provider === "cloudflare") {
    const token =
      params.userKeys?.cloudflareToken?.trim() || process.env["CLOUDFLARE_API_TOKEN"]?.trim();
    const accountId =
      params.userKeys?.cloudflareAccountId?.trim() || process.env["CLOUDFLARE_ACCOUNT_ID"]?.trim();
    if (!token || !accountId) return null;
    if (!/^@[a-zA-Z0-9_.\-/]+$/.test(selectedModel) || selectedModel.includes("..")) return null;
    if (!/^[a-zA-Z0-9_-]+$/.test(accountId)) return null;
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${selectedModel}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "system",
                content: "Devuelve únicamente JSON válido sin markdown ni texto adicional.",
              },
              { role: "user", content: params.prompt },
            ],
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) return null;
      const data = (await response.json()) as { result?: { response?: string } };
      return data.result?.response?.trim() || null;
    } catch {
      return null;
    }
  }

  const endpointCfg = getOpenAICompatibleConfig(params.provider);
  if (!endpointCfg) return null;
  const userKey = params.userKeys?.[params.provider]?.trim();
  const apiKey = userKey || process.env[endpointCfg.envKey]?.trim();
  if (!apiKey) return null;
  try {
    return await callOpenAICompatible(
      endpointCfg.url,
      apiKey,
      selectedModel,
      params.prompt,
      endpointCfg.headers,
      "Devuelve únicamente JSON válido sin bloques de código ni explicaciones.",
      10000,
    );
  } catch (err) {
    console.error(`${meta.label} structured extraction error:`, err);
    return null;
  }
}

function getOpenAICompatibleConfig(
  provider: Exclude<LlmProviderId, "gemini" | "cloudflare">,
): { url: string; envKey: string; headers?: Record<string, string> } | null {
  const map: Record<
    Exclude<LlmProviderId, "gemini" | "cloudflare">,
    { url: string; envKey: string; headers?: Record<string, string> }
  > = {
    nvidia: {
      url: "https://integrate.api.nvidia.com/v1/chat/completions",
      envKey: "NVIDIA_API_KEY",
    },
    groq: {
      url: "https://api.groq.com/openai/v1/chat/completions",
      envKey: "GROQ_API_KEY",
    },
    openrouter: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      envKey: "OPENROUTER_API_KEY",
      headers: {
        "X-Title": "Racha",
      },
    },
    opencode: {
      url: "https://opencode.ai/zen/v1/chat/completions",
      envKey: "OPENCODE_API_KEY",
    },
    mistral: {
      url: "https://api.mistral.ai/v1/chat/completions",
      envKey: "MISTRAL_API_KEY",
    },
    zai: {
      url: "https://api.z.ai/api/paas/v4/chat/completions",
      envKey: "ZAI_API_KEY",
    },
    sambanova: {
      url: "https://api.sambanova.ai/v1/chat/completions",
      envKey: "SAMBANOVA_API_KEY",
    },
  };
  return map[provider] ?? null;
}

async function callOpenAICompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  prompt: string,
  extraHeaders?: Record<string, string>,
  systemContent = "Eres un analista estadístico prudente de Racha. Responde siempre en español claro.",
  timeoutMs = 20000,
): Promise<string> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content: systemContent,
        },
        { role: "user", content: prompt },
      ],
      temperature: 0.2,
      max_tokens: 900,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("Empty model response");
  }
  return content;
}

export async function runProviderAnalysis(params: {
  provider: LlmProviderId;
  model?: string | undefined;
  prompt: string;
  userKeys?: UserApiKeys | undefined;
}): Promise<{ text: string; error: boolean }> {
  const meta = LLM_PROVIDERS.find((p) => p.id === params.provider);
  if (!meta) {
    return { text: "Proveedor de IA no reconocido.", error: true };
  }

  const selectedModel = params.model?.trim() || meta.defaultModel;

  if (params.provider === "gemini") {
    const apiKey = params.userKeys?.gemini?.trim() || process.env["GEMINI_API_KEY"]?.trim();
    if (!apiKey) {
      return {
        text: "Falta la API key de Google Gemini. Agrégala en Mi perfil > Ajustes de APIs o en el servidor.",
        error: true,
      };
    }
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
      const response = await ai.models.generateContent({
        model: selectedModel,
        contents: params.prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const text = response.text?.trim();
      if (!text) {
        return {
          text: "No se obtuvo respuesta de Gemini. Intenta nuevamente.",
          error: true,
        };
      }
      return { text, error: false };
    } catch (err) {
      console.error("Gemini API error:", err);
      return {
        text: "No se pudo completar el análisis con Gemini. Verifica tu clave o inténtalo más tarde.",
        error: true,
      };
    }
  }

  if (params.provider === "cloudflare") {
    const token =
      params.userKeys?.cloudflareToken?.trim() || process.env["CLOUDFLARE_API_TOKEN"]?.trim();
    const accountId =
      params.userKeys?.cloudflareAccountId?.trim() || process.env["CLOUDFLARE_ACCOUNT_ID"]?.trim();
    if (!token || !accountId) {
      return {
        text: "Faltan las credenciales de Cloudflare Workers AI. Agrégalas en Mi perfil > Ajustes de APIs o en el servidor.",
        error: true,
      };
    }
    if (!/^@[a-zA-Z0-9_.\-/]+$/.test(selectedModel) || selectedModel.includes("..")) {
      return { text: "Modelo de Cloudflare Workers AI inválido.", error: true };
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(accountId)) {
      return { text: "CLOUDFLARE_ACCOUNT_ID tiene un formato inválido.", error: true };
    }
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${selectedModel}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "system",
                content:
                  "Eres un analista estadístico prudente de Racha. Responde siempre en español claro.",
              },
              { role: "user", content: params.prompt },
            ],
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Cloudflare HTTP ${response.status}: ${errText.slice(0, 200)}`);
      }
      const data = (await response.json()) as { result?: { response?: string } };
      const text = data.result?.response?.trim();
      if (!text) throw new Error("Empty Cloudflare AI response");
      return { text, error: false };
    } catch (err) {
      console.error("Cloudflare Workers AI error:", err);
      return {
        text: "No se pudo obtener respuesta de Cloudflare Workers AI. Verifica credenciales y modelo.",
        error: true,
      };
    }
  }

  const cfg = getOpenAICompatibleConfig(params.provider);
  if (!cfg) {
    return { text: "Proveedor de IA no reconocido.", error: true };
  }
  const userKey = params.userKeys?.[params.provider]?.trim();
  const apiKey = userKey || process.env[cfg.envKey]?.trim();
  if (!apiKey) {
    return {
      text: `Falta la API key de ${meta.label} (${cfg.envKey}). Agrégala en Mi perfil > Ajustes de APIs o en el servidor.`,
      error: true,
    };
  }

  try {
    const text = await callOpenAICompatible(
      cfg.url,
      apiKey,
      selectedModel,
      params.prompt,
      cfg.headers,
    );
    return { text, error: false };
  } catch (err) {
    console.error(`${meta.label} API error:`, err);
    return {
      text: `No se pudo completar el análisis con ${meta.label}. Verifica tu clave o inténtalo más tarde.`,
      error: true,
    };
  }
}

export async function runVisionTicketExtraction(params: {
  imageBase64: string;
  mimeType: string;
  prompt: string;
  userKeys?: UserApiKeys | undefined;
}): Promise<{ text: string | null; provider: LlmProviderId | null; error?: string }> {
  const geminiKey = params.userKeys?.gemini?.trim() || process.env["GEMINI_API_KEY"]?.trim();
  if (geminiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: [
          {
            role: "user",
            parts: [
              { text: params.prompt },
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.imageBase64,
                },
              },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const text = response.text?.trim() || null;
      if (text) return { text, provider: "gemini" };
    } catch (err) {
      console.error("Gemini Vision ticket extraction error:", err);
    }
  }

  const openRouterKey =
    params.userKeys?.openrouter?.trim() || process.env["OPENROUTER_API_KEY"]?.trim();
  if (openRouterKey) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          "Content-Type": "application/json",
          "X-Title": "Racha",
        },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: params.prompt },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${params.mimeType};base64,${params.imageBase64}`,
                  },
                },
              ],
            },
          ],
          temperature: 0.1,
          max_tokens: 700,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = json.choices?.[0]?.message?.content?.trim() || null;
        if (text) return { text, provider: "openrouter" };
      }
    } catch (err) {
      console.error("OpenRouter Vision fallback error:", err);
    }
  }

  return {
    text: null,
    provider: null,
    error:
      "Falta GEMINI_API_KEY (u OpenRouter) para leer capturas de ticket. Agrégala en Mi perfil > Ajustes de APIs.",
  };
}
