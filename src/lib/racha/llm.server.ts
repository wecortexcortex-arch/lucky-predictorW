import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { LLM_PROVIDERS, type LlmProviderId } from "./providers";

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

async function callOpenAICompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  prompt: string,
  extraHeaders?: Record<string, string>,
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
          content:
            "Eres un analista estadístico prudente de Racha. Responde siempre en español claro.",
        },
        { role: "user", content: prompt },
      ],
      temperature: 0.3,
      max_tokens: 550,
    }),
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
}): Promise<{ text: string; error: boolean }> {
  const meta = LLM_PROVIDERS.find((p) => p.id === params.provider);
  if (!meta) {
    return { text: "Proveedor de IA no reconocido.", error: true };
  }

  const selectedModel = params.model?.trim() || meta.defaultModel;

  if (params.provider === "gemini") {
    const apiKey = process.env["GEMINI_API_KEY"]?.trim();
    if (!apiKey) {
      return {
        text: "Configura GEMINI_API_KEY en el servidor (Settings > Secrets o .env) para usar Google Gemini.",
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
        text: "No se pudo completar el análisis con Gemini. Verifica tu GEMINI_API_KEY o inténtalo más tarde.",
        error: true,
      };
    }
  }

  if (params.provider === "cloudflare") {
    const token = process.env["CLOUDFLARE_API_TOKEN"]?.trim();
    const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"]?.trim();
    if (!token || !accountId) {
      return {
        text: "Configura CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID en el servidor para usar Cloudflare Workers AI.",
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

  const endpointMap: Record<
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

  const cfg = endpointMap[params.provider];
  const apiKey = process.env[cfg.envKey]?.trim();
  if (!apiKey) {
    return {
      text: `Configura ${cfg.envKey} en el servidor (Settings > Secrets o .env) para usar ${meta.label}.`,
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
      text: `No se pudo completar el análisis con ${meta.label}. Verifica la clave o inténtalo más tarde.`,
      error: true,
    };
  }
}
