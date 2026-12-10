import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Camera,
  Check,
  ChevronRight,
  CloudOff,
  Clock,
  Cpu,
  CreditCard,
  Crown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  Globe,
  History,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Target,
  Trash2,
  TrendingUp,
  UserRound,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  clearAuthDebugLogs,
  createGoogleTabAuthSession,
  getAuthDebugLogs,
  prewarmGoogleAuth,
  pushAuthDebug,
  REDIRECT_STORAGE_BLOCKED_KEY,
  resolvedAuthDomain,
  signInWithGoogle,
  signInWithGoogleRedirect,
  signInWithGoogleTab,
  signOutFirebase,
  type GoogleTabAuthSession,
} from "@/lib/firebase/client";
import {
  analyzePrediction,
  getLlmProvidersStatus,
  parseTicketImage,
  searchEvents,
} from "@/lib/racha/ai.functions";
import {
  createStripeCheckout,
  createStripePortal,
  getBillingConfigStatus,
  getUserBillingStatus,
  PLAN_CATALOG,
  verifyStripeCheckout,
} from "@/lib/racha/billing.functions";
import type { BillingPlanId, BillingStatus } from "@/lib/racha/billing.server";
import {
  addCustomCategory,
  DEFAULT_CATEGORIES,
  getStoredCustomCategories,
  inferCategoryFromText,
  isMarketCategory,
  mergeAllCategories,
  normalizeCategoryName,
  removeCustomCategory,
} from "@/lib/racha/categories";
import {
  applyQueueToPredictions,
  compressAvatarToDataUrl,
  createPredictionRecord,
  deletePredictionRecord,
  fetchUserProfile,
  flushSyncQueue,
  getCachedPredictions,
  getCachedProfile,
  getSyncQueue,
  subscribeUserPredictions,
  updatePredictionOutcome,
  upsertUserProfile,
  type PredictionRecord,
} from "@/lib/racha/offline-store";
import type { OpportunityItem, SearchSource } from "@/lib/racha/opportunities";
import { LLM_PROVIDERS, PROVIDER_PREF_KEY, type LlmProviderId } from "@/lib/racha/providers";
import { calculateStats, calculateTipsterAudit } from "@/lib/racha/statistics";
import {
  clearStoredUserApiKeys,
  getStoredUserApiKeys,
  hasUserProviderKey,
  PROVIDER_KEY_URLS,
  saveStoredUserApiKeys,
  type UserApiKeys,
} from "@/lib/racha/user-keys";
import { useRachaAuth } from "./auth-context";
import { GoogleMark } from "./google-mark";
import { OfflineIndicator, PWAInstallButton, useOnlineStatus } from "./pwa-controls";

type View = "dashboard" | "history" | "stats" | "explore" | "profile";

type Source = SearchSource;

function toLocalDateTimeInput(iso?: string | null): string {
  const base = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(base.getTime()) ? new Date() : base;
  const shifted = new Date(safe.getTime() - safe.getTimezoneOffset() * 60 * 1000);
  return shifted.toISOString().slice(0, 16);
}

interface ProviderPref {
  provider: LlmProviderId;
  model: string;
}

const titles: Record<View, string> = {
  dashboard: "Tu suerte, en números.",
  history: "Tu historial.",
  stats: "El patrón detrás de la racha.",
  explore: "Próximos eventos y mercados.",
  profile: "Tu perfil.",
};

const nav = [
  { to: "/", label: "Resumen", icon: LayoutDashboard, view: "dashboard" },
  { to: "/historial", label: "Historial", icon: History, view: "history" },
  { to: "/estadisticas", label: "Estadísticas", icon: BarChart3, view: "stats" },
  { to: "/explorar", label: "Explorar con IA", icon: Sparkles, view: "explore" },
  { to: "/perfil", label: "Mi perfil", icon: UserRound, view: "profile" },
] as const;

async function compressTicketImageToBase64(file: File): Promise<{
  base64: string;
  mimeType: "image/jpeg";
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error("Canvas unavailable"));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(objectUrl);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        const base64 = dataUrl.split(",")[1] ?? "";
        if (!base64) {
          reject(new Error("Empty image"));
          return;
        }
        resolve({ base64, mimeType: "image/jpeg" });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Invalid image"));
    };
    img.src = objectUrl;
  });
}

function getDefaultProviderPref(): ProviderPref {
  const defaultMeta = LLM_PROVIDERS[0]!;
  return { provider: defaultMeta.id, model: defaultMeta.defaultModel };
}

function readStoredProviderPref(): ProviderPref {
  const fallback = getDefaultProviderPref();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(PROVIDER_PREF_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ProviderPref>;
    const matched = LLM_PROVIDERS.find((p) => p.id === parsed.provider) ?? LLM_PROVIDERS[0]!;
    const model =
      typeof parsed.model === "string" && parsed.model.trim() ? parsed.model : matched.defaultModel;
    return { provider: matched.id, model };
  } catch {
    return fallback;
  }
}

export function Workspace({ view = "dashboard" }: { view?: View }) {
  const { user, ready } = useRachaAuth();
  const isOnline = useOnlineStatus();

  const [authOpen, setAuthOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PredictionRecord | null>(null);
  const [period, setPeriod] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [tipsterFilter, setTipsterFilter] = useState("all");
  const [filter, setFilter] = useState("all");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const [customCategories, setCustomCategories] = useState<string[]>([]);
  const [addingCatModal, setAddingCatModal] = useState(false);
  const [newCatModalName, setNewCatModalName] = useState("");
  const [addingCatExplore, setAddingCatExplore] = useState(false);
  const [newCatExploreName, setNewCatExploreName] = useState("");
  const [newCatProfileName, setNewCatProfileName] = useState("");

  const [avatar, setAvatar] = useState("");
  const [displayName, setDisplayName] = useState("");

  const [draft, setDraft] = useState<{
    event_name: string;
    pick: string;
    category: string;
    played_at: string;
    outcome: "pending" | "win" | "loss";
    odds: string;
    stake: string;
    tipster: string;
    notes: string;
    source_url: string;
  }>({
    event_name: "",
    pick: "",
    category: "Fútbol",
    played_at: "",
    outcome: "pending",
    odds: "",
    stake: "",
    tipster: "",
    notes: "",
    source_url: "",
  });

  const [scanningTicket, setScanningTicket] = useState(false);
  const [ticketOcrNotice, setTicketOcrNotice] = useState("");

  const [queryText, setQueryText] = useState("");
  const [searchCategory, setSearchCategory] = useState("Todas");
  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [analysis, setAnalysis] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");

  const [providerPref, setProviderPref] = useState<ProviderPref>(() => getDefaultProviderPref());
  const [providerStatuses, setProviderStatuses] = useState<Record<string, boolean>>({});
  const [parallelConfigured, setParallelConfigured] = useState<boolean | null>(null);

  const [userKeys, setUserKeys] = useState<UserApiKeys>({});
  const [apiKeysDraft, setApiKeysDraft] = useState<UserApiKeys>({});
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [apiKeysNotice, setApiKeysNotice] = useState("");

  const [billingStatus, setBillingStatus] = useState<BillingStatus>({
    billingConfigured: false,
    availablePlans: { pro_monthly: false, pro_yearly: false, lifetime_byok: false },
    activePlan: "free",
    status: "free",
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    hasCustomer: false,
  });
  const [billingBusy, setBillingBusy] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState("");

  const search = useServerFn(searchEvents);
  const analyze = useServerFn(analyzePrediction);
  const scanTicket = useServerFn(parseTicketImage);
  const loadProvidersStatus = useServerFn(getLlmProvidersStatus);
  const loadBillingConfig = useServerFn(getBillingConfigStatus);
  const loadUserBilling = useServerFn(getUserBillingStatus);
  const startCheckout = useServerFn(createStripeCheckout);
  const verifyCheckout = useServerFn(verifyStripeCheckout);
  const openBillingPortal = useServerFn(createStripePortal);

  const activeProviderMeta =
    LLM_PROVIDERS.find((p) => p.id === providerPref.provider) ?? LLM_PROVIDERS[0]!;

  const updateProvider = (nextProvider: LlmProviderId) => {
    const meta = LLM_PROVIDERS.find((p) => p.id === nextProvider) ?? LLM_PROVIDERS[0]!;
    const next: ProviderPref = { provider: meta.id, model: meta.defaultModel };
    setProviderPref(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(PROVIDER_PREF_KEY, JSON.stringify(next));
      } catch {
        // ignore quota issues
      }
    }
  };

  const updateModel = (nextModel: string) => {
    const next: ProviderPref = { provider: providerPref.provider, model: nextModel };
    setProviderPref(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(PROVIDER_PREF_KEY, JSON.stringify(next));
      } catch {
        // ignore quota issues
      }
    }
  };

  const refreshPendingCount = useCallback((uid?: string) => {
    if (!uid) {
      setPendingCount(0);
      return;
    }
    setPendingCount(getSyncQueue(uid).length);
  }, []);

  const syncPendingNow = useCallback(async () => {
    if (!user || !isOnline || syncing) return;
    const queued = getSyncQueue(user.uid);
    if (queued.length === 0) {
      setPendingCount(0);
      return;
    }
    setSyncing(true);
    try {
      const synced = await flushSyncQueue(user.uid);
      const remaining = getSyncQueue(user.uid);
      setPendingCount(remaining.length);
      setPredictions(applyQueueToPredictions(getCachedPredictions(user.uid), remaining));
      if (synced > 0) {
        setMessage(
          `Se sincronizaron ${synced} cambio${synced === 1 ? "" : "s"} pendiente${synced === 1 ? "" : "s"}.`,
        );
      }
    } finally {
      setSyncing(false);
    }
  }, [user, isOnline, syncing]);

  // Sync saved LLM preference on client after hydration
  useEffect(() => {
    setProviderPref(readStoredProviderPref());
  }, []);

  // Re-open auth dialog automatically if a redirect came back without session due to third-party storage partitioning
  useEffect(() => {
    if (typeof window === "undefined" || user) return;
    if (window.sessionStorage.getItem(REDIRECT_STORAGE_BLOCKED_KEY)) {
      setAuthOpen(true);
    }
    const onBlocked = () => setAuthOpen(true);
    window.addEventListener("racha:redirect-storage-blocked", onBlocked);
    return () => window.removeEventListener("racha:redirect-storage-blocked", onBlocked);
  }, [user]);

  // Fetch provider & billing configuration availability from server when online
  useEffect(() => {
    if (!isOnline) return;
    let active = true;
    loadProvidersStatus()
      .then((res) => {
        if (!active) return;
        const map: Record<string, boolean> = {};
        for (const item of res.providers) {
          map[item.id] = item.configured;
        }
        setProviderStatuses(map);
        setParallelConfigured(res.parallelConfigured);
      })
      .catch(() => {
        // Ignore when offline or unavailable
      });
    loadBillingConfig()
      .then((cfg) => {
        if (!active) return;
        setBillingStatus((prev) => ({
          ...prev,
          billingConfigured: cfg.billingConfigured,
          availablePlans: cfg.availablePlans,
        }));
      })
      .catch(() => {
        // Ignore when offline
      });
    return () => {
      active = false;
    };
  }, [isOnline, loadProvidersStatus, loadBillingConfig]);

  // Load user-specific custom categories & locally saved user API keys
  useEffect(() => {
    setCustomCategories(getStoredCustomCategories(user?.uid));
    const storedKeys = getStoredUserApiKeys(user?.uid);
    setUserKeys(storedKeys);
    setApiKeysDraft(storedKeys);
    setApiKeysNotice("");
  }, [user?.uid]);

  // Fetch authenticated Stripe billing status & verify Stripe checkout return
  useEffect(() => {
    if (!user || !isOnline) {
      if (!user) {
        setBillingStatus((prev) => ({
          ...prev,
          activePlan: "free",
          status: "free",
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          hasCustomer: false,
        }));
      }
      return;
    }

    let active = true;
    const params =
      typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const checkoutParam = params?.get("checkout");
    const sessionId = params?.get("session_id");

    const syncBilling = async () => {
      if (checkoutParam === "success" && sessionId) {
        try {
          const verified = await verifyCheckout({ data: { sessionId } });
          if (active && verified.verified) {
            setBillingNotice("Pago confirmado en Stripe. Tu plan ya está activo en tu cuenta.");
          } else if (active && verified.error) {
            setBillingNotice(verified.error);
          }
        } catch {
          if (active) setBillingNotice("No se pudo verificar el estado de la sesión de pago.");
        }
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", window.location.pathname);
        }
      } else if (checkoutParam === "canceled") {
        if (active) setBillingNotice("Proceso de pago cancelado. Sigues en el plan actual.");
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", window.location.pathname);
        }
      }

      try {
        const st = await loadUserBilling();
        if (active) setBillingStatus(st);
      } catch {
        // ignore transient billing fetch issues
      }
    };

    void syncBilling();
    return () => {
      active = false;
    };
  }, [user, isOnline, loadUserBilling, verifyCheckout]);

  // Subscribe to user's private predictions + hydrate local offline cache immediately
  useEffect(() => {
    if (!user) {
      setPredictions([]);
      setDisplayName("");
      setAvatar("");
      setPendingCount(0);
      setHistoryError("");
      setLoadingHistory(false);
      return;
    }

    const uid = user.uid;
    const cachedRows = applyQueueToPredictions(getCachedPredictions(uid), getSyncQueue(uid));
    setPredictions(cachedRows);
    refreshPendingCount(uid);
    setLoadingHistory(cachedRows.length === 0);
    setHistoryError("");

    const cachedProf = getCachedProfile(uid);
    setDisplayName(cachedProf?.display_name ?? user.displayName ?? "");
    setAvatar(cachedProf?.avatar_url ?? user.photoURL ?? "");

    fetchUserProfile(uid)
      .then((prof) => {
        if (!prof) return;
        setDisplayName(prof.display_name || user.displayName || "");
        setAvatar(prof.avatar_url || user.photoURL || "");
      })
      .catch(() => {
        // Fallback to cached profile / Google user fields
      });

    const unsub = subscribeUserPredictions(
      uid,
      (rows) => {
        setPredictions(rows);
        setLoadingHistory(false);
        setHistoryError("");
        refreshPendingCount(uid);
      },
      () => {
        setLoadingHistory(false);
        if (getCachedPredictions(uid).length === 0) {
          setHistoryError("No se pudo cargar tu historial remoto.");
        }
      },
    );

    return () => unsub();
  }, [user, refreshPendingCount]);

  // Auto-sync queued mutations whenever connection returns
  useEffect(() => {
    if (user && isOnline) {
      void syncPendingNow();
    }
  }, [user, isOnline, syncPendingNow]);

  const allCategories = useMemo(
    () => mergeAllCategories(customCategories, predictions),
    [customCategories, predictions],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of predictions) {
      counts[r.category] = (counts[r.category] ?? 0) + 1;
    }
    return counts;
  }, [predictions]);

  const allTipsters = useMemo(() => {
    const set = new Set<string>();
    for (const r of predictions) {
      set.add(r.tipster?.trim() || "Propio");
    }
    return [...set].sort((a, b) => {
      if (a === "Propio") return -1;
      if (b === "Propio") return 1;
      return a.localeCompare(b, "es");
    });
  }, [predictions]);

  const baseRows = useMemo(() => {
    const cutoff = period === "all" ? null : new Date();
    if (cutoff) cutoff.setDate(cutoff.getDate() - Number(period));
    return predictions.filter((r) => {
      if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
      if (cutoff && new Date(r.played_at) < cutoff) return false;
      return true;
    });
  }, [predictions, period, categoryFilter]);

  const tipsterAudit = useMemo(() => calculateTipsterAudit(baseRows), [baseRows]);
  const losingTipsters = useMemo(
    () => tipsterAudit.filter((t) => t.verdict === "losing"),
    [tipsterAudit],
  );

  const rows = useMemo(() => {
    if (tipsterFilter === "all") return baseRows;
    return baseRows.filter((r) => (r.tipster?.trim() || "Propio") === tipsterFilter);
  }, [baseRows, tipsterFilter]);

  const stats = useMemo(() => calculateStats(rows), [rows]);
  const shown = useMemo(
    () => rows.filter((r) => filter === "all" || r.outcome === filter),
    [rows, filter],
  );
  const name = displayName || user?.displayName || "Tu cuenta";

  function registerCategory(rawName: string): string | null {
    const clean = normalizeCategoryName(rawName);
    if (!clean || clean.toLowerCase() === "todas") return null;
    const updated = addCustomCategory(clean, user?.uid);
    setCustomCategories(updated);
    const matchedExisting = allCategories.find((c) => c.toLowerCase() === clean.toLowerCase());
    return matchedExisting ?? clean;
  }

  function deleteCustomCategory(catName: string) {
    const updated = removeCustomCategory(catName, user?.uid);
    setCustomCategories(updated);
    if (categoryFilter === catName) setCategoryFilter("all");
    if (searchCategory === catName) setSearchCategory("Todas");
  }

  function requireLogin(action: () => void) {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    action();
  }

  function openNew(
    prefill?:
      | Source
      | {
          title: string;
          url: string;
          pick?: string;
          playedAtIso?: string | null;
        },
    preferredCategory?: string,
  ) {
    setMessage("");
    setTicketOcrNotice("");
    setAddingCatModal(false);
    setNewCatModalName("");
    const resolvedCategory =
      preferredCategory ??
      (prefill
        ? inferCategoryFromText(`${prefill.title} ${queryText}`, allCategories[0] ?? "Fútbol")
        : categoryFilter !== "all"
          ? categoryFilter
          : (allCategories[0] ?? "Fútbol"));
    const playedAtIso = prefill && "playedAtIso" in prefill ? prefill.playedAtIso : undefined;
    const prefillPick = prefill && "pick" in prefill ? (prefill.pick ?? "") : "";
    setDraft({
      event_name: prefill?.title ?? "",
      pick: prefillPick,
      category: resolvedCategory,
      played_at: toLocalDateTimeInput(playedAtIso),
      outcome: "pending",
      odds: "",
      stake: "",
      tipster: tipsterFilter !== "all" && tipsterFilter !== "Propio" ? tipsterFilter : "",
      notes: "",
      source_url: prefill?.url ?? "",
    });
    setNewOpen(true);
  }

  async function handleScanTicket(file: File | undefined) {
    if (!file) return;
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!isOnline) {
      setMessage("El escaneo de capturas con IA requiere conexión a internet.");
      return;
    }
    const validTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
    if (!validTypes.has(file.type)) {
      setMessage("Sube una captura en formato PNG, JPG o WebP.");
      return;
    }
    setScanningTicket(true);
    setMessage("");
    setTicketOcrNotice("");
    try {
      const { base64, mimeType } = await compressTicketImageToBase64(file);
      const res = await scanTicket({
        data: {
          imageBase64: base64,
          mimeType,
          userKeys,
        },
      });
      if (!res.ok) {
        setMessage(res.error);
        return;
      }
      const ext = res.extracted;
      const matchedCat =
        allCategories.find((c) => c.toLowerCase() === ext.category.toLowerCase()) ??
        ext.category ??
        draft.category;
      setDraft((prev) => ({
        ...prev,
        event_name: ext.event_name || prev.event_name,
        category: matchedCat || prev.category,
        pick: ext.pick || prev.pick,
        odds: ext.odds !== null ? String(ext.odds) : prev.odds,
        stake: ext.stake !== null ? String(ext.stake) : prev.stake,
        played_at: ext.played_at ? toLocalDateTimeInput(ext.played_at) : prev.played_at,
        tipster: ext.tipster || prev.tipster,
        notes: ext.notes || prev.notes,
      }));
      setTicketOcrNotice(
        `Captura leída con ${res.provider ?? "IA Vision"}. Revisa los campos y guarda tu pronóstico.`,
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "";
      if (/unauthorized|inicia sesión|token/i.test(rawMsg)) {
        setAuthOpen(true);
      } else {
        setMessage("No se pudo procesar la imagen del ticket.");
      }
    } finally {
      setScanningTicket(false);
    }
  }

  async function savePrediction(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setMessage("");

    const rawOdds = draft.odds.trim().replace(",", ".");
    const rawStake = draft.stake.trim().replace(",", ".");
    const parsedOdds = rawOdds ? Number(rawOdds) : undefined;
    const parsedStake = rawStake ? Number(rawStake) : undefined;

    if (
      parsedOdds !== undefined &&
      (!Number.isFinite(parsedOdds) || parsedOdds < 1.01 || parsedOdds > 1000)
    ) {
      setMessage("La cuota debe ser un número entre 1.01 y 1000.");
      return;
    }
    if (
      parsedStake !== undefined &&
      (!Number.isFinite(parsedStake) || parsedStake < 0.01 || parsedStake > 1000000)
    ) {
      setMessage("Las unidades o importe deben estar entre 0.01 y 1,000,000.");
      return;
    }

    setBusy(true);
    try {
      const cleanSources = sources
        .filter((s) => s.title.trim() && s.url.trim())
        .slice(0, 5)
        .map((s) => ({ title: s.title.trim(), url: s.url.trim() }));

      await createPredictionRecord(user.uid, {
        event_name: draft.event_name,
        category: draft.category,
        pick: draft.pick,
        played_at: new Date(draft.played_at).toISOString(),
        outcome: draft.outcome,
        ...(parsedOdds !== undefined ? { odds: parsedOdds } : {}),
        ...(parsedStake !== undefined ? { stake: parsedStake } : {}),
        ...(draft.tipster.trim() ? { tipster: draft.tipster.trim().slice(0, 80) } : {}),
        ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
        ...(draft.source_url.trim() ? { source_url: draft.source_url.trim() } : {}),
        ...(analysis.trim() ? { ai_analysis: analysis.trim() } : {}),
        ...(cleanSources.length > 0 ? { ai_sources: cleanSources } : {}),
      });

      const updatedQueue = getSyncQueue(user.uid);
      setPredictions(applyQueueToPredictions(getCachedPredictions(user.uid), updatedQueue));
      refreshPendingCount(user.uid);
      setNewOpen(false);
      if (!isOnline) {
        setMessage("Pronóstico guardado en tu dispositivo. Se enviará al recuperar conexión.");
      }
    } catch {
      setMessage("No se pudo guardar. Revisa los campos e inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function changeOutcome(id: string, value: "pending" | "win" | "loss") {
    if (!user) return;
    setMessage("");
    try {
      await updatePredictionOutcome(user.uid, id, value);
      const updatedQueue = getSyncQueue(user.uid);
      setPredictions(applyQueueToPredictions(getCachedPredictions(user.uid), updatedQueue));
      refreshPendingCount(user.uid);
    } catch {
      setMessage("No se pudo actualizar el resultado.");
    }
  }

  async function confirmDeletePrediction() {
    if (!user || !deleteTarget) return;
    setBusy(true);
    setMessage("");
    try {
      await deletePredictionRecord(user.uid, deleteTarget.id);
      const updatedQueue = getSyncQueue(user.uid);
      setPredictions(applyQueueToPredictions(getCachedPredictions(user.uid), updatedQueue));
      refreshPendingCount(user.uid);
      setDeleteTarget(null);
    } catch {
      setMessage("No se pudo eliminar el pronóstico.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await signOutFirebase();
    setPredictions([]);
    setDisplayName("");
    setAvatar("");
    setPendingCount(0);
    setAuthOpen(false);
  }

  async function doSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!isOnline) {
      setSearchError("La búsqueda web en Parallel requiere conexión a internet.");
      return;
    }
    setSearching(true);
    setSearchError("");
    setAnalysis("");
    try {
      const tz =
        typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
      const result = await search({
        data: {
          query: queryText,
          category: searchCategory,
          provider: providerPref.provider,
          model: providerPref.model,
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
          timeZone: tz || "UTC",
          userKeys,
        },
      });
      setOpportunities(result.opportunities ?? []);
      setSources(result.sources ?? []);
      setHasSearched(true);
      setSearchError(
        result.error ??
          (result.warnings.length
            ? (result.warnings[0] ??
              "La búsqueda devolvió advertencias; verifica las fechas en las fuentes.")
            : ""),
      );
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : "";
      if (/unauthorized|inicia sesión|sesión expiró|token/i.test(rawMessage)) {
        setSearchError(
          rawMessage.replace(/^Unauthorized:\s*/i, "") ||
            "Inicia sesión con Google para buscar con Parallel.",
        );
        setAuthOpen(true);
      } else {
        setSearchError(
          rawMessage && rawMessage.length <= 180 && !/<!doctype|<html/i.test(rawMessage)
            ? rawMessage
            : "No se pudo consultar Parallel. Conservamos tu búsqueda.",
        );
      }
    } finally {
      setSearching(false);
    }
  }

  async function doAnalyze(event: string, pick: string, category = "General") {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!isOnline) {
      setAnalysis("El análisis con IA requiere conexión a internet. Tu borrador sigue guardado.");
      return;
    }
    setAnalyzing(true);
    setAnalysis("");
    try {
      const recentHistory = predictions.slice(0, 40).map((r) => ({
        outcome: r.outcome,
        category: r.category,
        played_at: r.played_at,
      }));
      const result = await analyze({
        data: {
          event,
          pick,
          category,
          sources,
          provider: providerPref.provider,
          model: providerPref.model,
          history: recentHistory,
          userKeys,
        },
      });
      setAnalysis(result.text);
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : "";
      if (/unauthorized|inicia sesión|sesión expiró|token/i.test(rawMessage)) {
        setAnalysis(
          rawMessage.replace(/^Unauthorized:\s*/i, "") ||
            "Inicia sesión con Google para usar el análisis con IA.",
        );
        setAuthOpen(true);
      } else {
        setAnalysis("No se pudo obtener el análisis. Inténtalo más tarde.");
      }
    } finally {
      setAnalyzing(false);
    }
  }

  function exportRows() {
    const esc = (s: string) => `"${s.replaceAll('"', '""')}"`;
    const csv = [
      "Fecha,Evento,Categoría,Tipster,Elección,Cuota,Unidades,Resultado,Beneficio_Neto,Notas",
      ...rows.map((r) => {
        const unit = r.stake ?? 1;
        const profit =
          typeof r.odds === "number" && (r.outcome === "win" || r.outcome === "loss")
            ? (r.outcome === "win" ? unit * (r.odds - 1) : -unit).toFixed(2)
            : "";
        return [
          r.played_at,
          r.event_name,
          r.category,
          r.tipster?.trim() || "Propio",
          r.pick,
          typeof r.odds === "number" ? String(r.odds) : "",
          typeof r.stake === "number" ? String(r.stake) : "",
          r.outcome === "win" ? "Acierto" : r.outcome === "loss" ? "Fallo" : "Pendiente",
          profit,
          r.notes ?? "",
        ]
          .map(esc)
          .join(",");
      }),
    ].join("\n");
    const url = URL.createObjectURL(
      new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" }),
    );
    const a = document.createElement("a");
    a.href = url;
    const slug =
      categoryFilter === "all"
        ? "todo"
        : categoryFilter
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "");
    a.download = `racha-historial-${slug || "todo"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCheckout(plan: Exclude<BillingPlanId, "free">) {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!isOnline) {
      setBillingNotice("Conéctate a internet para abrir el pago seguro con Stripe.");
      return;
    }
    setBillingBusy(plan);
    setBillingNotice("");
    try {
      const res = await startCheckout({ data: { plan } });
      if (res.url) {
        window.location.href = res.url;
        return;
      }
      setBillingNotice(res.error ?? "No se pudo iniciar el pago con Stripe.");
    } catch {
      setBillingNotice("No se pudo conectar con Stripe ahora mismo.");
    } finally {
      setBillingBusy(null);
    }
  }

  async function handleOpenPortal() {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!isOnline) {
      setBillingNotice("Necesitas internet para abrir el portal de facturación.");
      return;
    }
    setBillingBusy("portal");
    setBillingNotice("");
    try {
      const res = await openBillingPortal();
      if (res.url) {
        window.location.href = res.url;
        return;
      }
      setBillingNotice(res.error ?? "No se pudo abrir el portal de suscripción.");
    } catch {
      setBillingNotice("No se pudo abrir el portal de facturación.");
    } finally {
      setBillingBusy(null);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setMessage("");
    try {
      await upsertUserProfile(user.uid, {
        display_name: displayName,
        ...(avatar ? { avatar_url: avatar } : {}),
        ...(user.email ? { email: user.email } : {}),
      });
      refreshPendingCount(user.uid);
      setMessage(
        isOnline
          ? "Perfil guardado."
          : "Perfil guardado localmente. Se enviará al recuperar conexión.",
      );
    } catch {
      setMessage("No se pudo actualizar el perfil.");
    } finally {
      setBusy(false);
    }
  }

  async function uploadAvatar(file: File | undefined) {
    if (!file || !user) return;
    setBusy(true);
    setMessage("");
    try {
      const validTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
      if (!validTypes.has(file.type)) {
        throw new Error("Invalid type");
      }
      const dataUrl = await compressAvatarToDataUrl(file);
      setAvatar(dataUrl);
      await upsertUserProfile(user.uid, {
        display_name: displayName || user.displayName || "Usuario",
        avatar_url: dataUrl,
        ...(user.email ? { email: user.email } : {}),
      });
      refreshPendingCount(user.uid);
      setMessage(
        isOnline
          ? "Avatar actualizado."
          : "Avatar guardado localmente. Se sincronizará al volver en línea.",
      );
    } catch {
      setMessage("No se pudo procesar la imagen. Usa JPG, PNG o WebP.");
    } finally {
      setBusy(false);
    }
  }

  function saveApiKeysSettings(e: React.FormEvent) {
    e.preventDefault();
    const saved = saveStoredUserApiKeys(apiKeysDraft, user?.uid);
    setUserKeys(saved);
    setApiKeysDraft(saved);
    setApiKeysNotice("Claves guardadas en este navegador. Ya puedes usarlas en Explorar con IA.");
  }

  function clearApiKeysSettings() {
    const empty = clearStoredUserApiKeys(user?.uid);
    setUserKeys(empty);
    setApiKeysDraft(empty);
    setRevealedKeys({});
    setApiKeysNotice("Se borraron tus claves locales de este dispositivo.");
  }

  function toggleRevealKey(field: string) {
    setRevealedKeys((prev) => ({ ...prev, [field]: !prev[field] }));
  }

  const hasLocalProviderKey = hasUserProviderKey(userKeys, providerPref.provider);
  const currentProviderConfigured = hasLocalProviderKey
    ? true
    : providerStatuses[providerPref.provider];
  const effectiveParallelConfigured = userKeys.parallel?.trim() ? true : parallelConfigured;

  return (
    <div className="racha-layout">
      <aside className="racha-sidebar" aria-label="Navegación principal">
        <Link
          to="/"
          activeOptions={{ exact: true }}
          activeProps={{ className: "" }}
          className="brand"
        >
          <span className="brand-symbol">
            <Activity size={24} />
          </span>
          racha<span className="text-primary">.</span>
        </Link>
        <div className="nav-label">TU ESPACIO</div>
        <nav>
          {nav.map((n) => (
            <Link
              key={n.view}
              to={n.to}
              activeOptions={{ exact: true }}
              activeProps={{ className: "" }}
              className={`nav-item ${view === n.view ? "active" : ""}`}
            >
              <n.icon />
              <span>{n.label}</span>
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="mini-note">
            <ShieldCheck size={16} className="mb-2 text-primary" />
            Tu historial es solo tuyo.
            <br />
            Funciona incluso sin conexión.
          </div>
          <Link
            to="/perfil"
            activeOptions={{ exact: true }}
            activeProps={{ className: "" }}
            className={`nav-item ${view === "profile" ? "active" : ""}`}
          >
            <Crown className={billingStatus.activePlan !== "free" ? "text-primary" : ""} />
            <span>
              {billingStatus.activePlan === "free"
                ? "Plan Base · Mejorar"
                : billingStatus.activePlan === "lifetime_byok"
                  ? "BYOK Lifetime"
                  : "Racha Pro"}
            </span>
          </Link>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="topbar">
          <Link
            to="/"
            activeOptions={{ exact: true }}
            activeProps={{ className: "" }}
            className="brand mobile-brand"
          >
            <span className="brand-symbol">
              <Activity size={20} />
            </span>
            racha<span className="text-primary">.</span>
          </Link>
          <div className="topbar-breadcrumb">
            Mi espacio <ChevronRight size={12} />
            <span className="text-foreground">{nav.find((n) => n.view === view)?.label}</span>
          </div>
          <div className="topbar-actions">
            <span className="quiet topbar-status flex items-center gap-2">
              <span className={`status-dot ${!isOnline ? "offline" : ""}`} />
              {!isOnline ? "Sin conexión" : "Historial privado"}
            </span>
            <PWAInstallButton />
            {user ? (
              <>
                <Link
                  to="/perfil"
                  activeProps={{ className: "" }}
                  title={name}
                  className="inline-flex min-h-[40px] items-center"
                >
                  {avatar ? (
                    <img src={avatar} alt={name} className="avatar" />
                  ) : (
                    <UserRound size={19} />
                  )}
                </Link>
                <Button
                  variant="ghost"
                  size="icon"
                  title="Cerrar sesión"
                  aria-label="Cerrar sesión"
                  onClick={logout}
                  className="min-h-[40px] min-w-[40px]"
                >
                  <LogOut />
                </Button>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAuthOpen(true)}
                disabled={!ready}
                className="min-h-[40px]"
              >
                Entrar <ArrowRight />
              </Button>
            )}
          </div>
        </header>

        <main className="workspace">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {view === "explore"
                  ? "INTELIGENCIA + EVIDENCIA"
                  : "MENOS INTUICIÓN. MÁS PERSPECTIVA."}
              </div>
              <h1>{titles[view]}</h1>
              <p className="subtitle">
                {view === "dashboard"
                  ? "Cada acierto, cada fallo. Una mirada honesta a tus decisiones."
                  : view === "history"
                    ? "Filtra todas tus decisiones por categoría o revisa el historial completo."
                    : view === "stats"
                      ? "Resultados reales por categoría o en todo tu historial."
                      : view === "explore"
                        ? "Busca partidos que no hayan acabado, forex (USDT, EUR/USD), acciones, oro u otras categorías."
                        : "Personaliza tu nombre, avatar y tus categorías."}
              </p>
            </div>
            {view !== "explore" && view !== "profile" && (
              <div className="heading-controls">
                <select
                  aria-label="Categoría del historial"
                  className="period-select category-select"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                >
                  <option value="all">Todas las categorías ({predictions.length})</option>
                  {allCategories.map((cat) => {
                    const count = categoryCounts[cat] ?? 0;
                    return (
                      <option key={cat} value={cat}>
                        {count > 0 ? `${cat} (${count})` : cat}
                      </option>
                    );
                  })}
                </select>
                {allTipsters.length > 0 && (
                  <select
                    aria-label="Tipster o estrategia"
                    className="period-select category-select"
                    value={tipsterFilter}
                    onChange={(e) => setTipsterFilter(e.target.value)}
                  >
                    <option value="all">Todos los tipsters ({allTipsters.length})</option>
                    {allTipsters.map((tip) => (
                      <option key={tip} value={tip}>
                        Tipster: {tip}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label="Periodo de estadísticas"
                  className="period-select"
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                >
                  <option value="all">Todo el historial</option>
                  <option value="30">Últimos 30 días</option>
                  <option value="7">Últimos 7 días</option>
                </select>
              </div>
            )}
          </div>

          {message && (
            <p className="subtitle mb-4" role="status">
              {message}
            </p>
          )}
          {historyError && (
            <p className="error-note mb-4">
              {historyError}{" "}
              {!isOnline &&
                "Mostrando la copia guardada en tu dispositivo mientras vuelves en línea."}
            </p>
          )}

          {(view === "dashboard" || view === "stats") && (
            <>
              <section className="metrics">
                <Metric
                  label="Pronósticos registrados"
                  value={stats.total}
                  foot={`${stats.pending} pendientes de resultado`}
                  icon={<Target />}
                />
                <Metric
                  label="Aciertos"
                  value={stats.wins}
                  foot="Decisiones que salieron a tu favor"
                  type="success"
                  icon={<ArrowUpRight />}
                />
                <Metric
                  label="Fallos"
                  value={stats.losses}
                  foot="También son parte del camino"
                  type="failure"
                  icon={<ArrowDownRight />}
                />
                <Metric
                  label="Tasa de acierto"
                  value={stats.settled.length ? `${stats.rate}%` : "—"}
                  foot={`${stats.settled.length} pronósticos resueltos`}
                  type="highlight"
                  icon={<TrendingUp />}
                />
              </section>
              <section className="roi-strip" aria-label="Rendimiento económico y ROI">
                <article
                  className={`roi-card ${
                    stats.financials.settledWithOdds > 0
                      ? stats.financials.netProfit >= 0
                        ? "win"
                        : "loss"
                      : ""
                  }`}
                >
                  <div className="roi-card-label">Beneficio neto</div>
                  <div className="roi-card-value">
                    {stats.financials.settledWithOdds > 0
                      ? `${stats.financials.netProfit >= 0 ? "+" : ""}${stats.financials.netProfit} u`
                      : "—"}
                  </div>
                  <div className="quiet">
                    {stats.financials.settledWithOdds > 0
                      ? `${stats.financials.totalStaked} u arriesgadas en resueltos`
                      : "Agrega cuota y unidades para medir ganancia"}
                  </div>
                </article>
                <article
                  className={`roi-card ${
                    stats.financials.roiPercent !== null
                      ? stats.financials.roiPercent >= 0
                        ? "win"
                        : "loss"
                      : ""
                  }`}
                >
                  <div className="roi-card-label">ROI / Yield</div>
                  <div className="roi-card-value">
                    {stats.financials.roiPercent !== null
                      ? `${stats.financials.roiPercent >= 0 ? "+" : ""}${stats.financials.roiPercent}%`
                      : "—"}
                  </div>
                  <div className="quiet">
                    {stats.financials.settledWithOdds > 0
                      ? `Sobre ${stats.financials.settledWithOdds} picks con cuota`
                      : "Sin picks resueltos con cuota"}
                  </div>
                </article>
                <article className="roi-card">
                  <div className="roi-card-label">Cuota media</div>
                  <div className="roi-card-value">
                    {stats.financials.averageOdds !== null
                      ? `x${stats.financials.averageOdds}`
                      : "—"}
                  </div>
                  <div className="quiet">Promedio decimal en resueltos</div>
                </article>
                <article className="roi-card">
                  <div className="roi-card-label">Riesgo pendiente</div>
                  <div className="roi-card-value">{stats.financials.pendingRisk} u</div>
                  <div className="quiet">Excluido de ROI y tasa de acierto</div>
                </article>
              </section>
              <div className="analytics-grid">
                <section className="chart-panel">
                  <div className="section-head">
                    <h2 className="section-title">Evolución de tus aciertos</h2>
                    <span className="quiet flex items-center gap-2">
                      <span className="status-dot" />
                      Precisión acumulada
                    </span>
                  </div>
                  <p className="quiet">Cada punto es un pronóstico resuelto</p>
                  <Evolution points={stats.evolution} />
                </section>
                <section className="patterns">
                  <h2 className="section-title">
                    <Flame className="text-primary" />
                    El pulso de tu racha
                  </h2>
                  <div className="pattern-row">
                    <span>Racha actual</span>
                    <strong
                      className={
                        stats.currentOutcome === "win"
                          ? "text-success"
                          : stats.currentOutcome === "loss"
                            ? "text-destructive"
                            : ""
                      }
                    >
                      {stats.current
                        ? `${stats.current} ${stats.currentOutcome === "win" ? "aciertos" : "fallos"}`
                        : "—"}
                    </strong>
                  </div>
                  <div className="pattern-row">
                    <span>Mejor racha de aciertos</span>
                    <strong>{stats.best || "—"}</strong>
                  </div>
                  <div className="pattern-row">
                    <span>Fallos por cada acierto</span>
                    <strong>{stats.failuresPerWin?.toFixed(1) ?? "—"}</strong>
                  </div>
                  <div className="pattern-row">
                    <span>Fallos antes de acertar · media</span>
                    <strong>{stats.averageGap?.toFixed(1) ?? "—"}</strong>
                  </div>
                  <p className="quiet mt-4">ÚLTIMOS RESULTADOS</p>
                  <div className="sequence">
                    {stats.settled.length ? (
                      stats.settled.slice(-12).map((r, i) => (
                        <span
                          key={i}
                          className={r.outcome}
                          title={r.outcome === "win" ? "Acierto" : "Fallo"}
                        >
                          {r.outcome === "win" ? "A" : "F"}
                        </span>
                      ))
                    ) : (
                      <span className="quiet">—</span>
                    )}
                  </div>
                </section>
              </div>
              {tipsterAudit.length > 0 && (
                <section className="audit-panel" aria-label="Auditoría de Tipsters y Estrategias">
                  <div className="section-head flex-wrap">
                    <h2 className="section-title">
                      <Users className="text-primary" />
                      Auditoría de Tipsters y Estrategias
                    </h2>
                    {tipsterFilter !== "all" && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-[36px]"
                        onClick={() => setTipsterFilter("all")}
                      >
                        Mostrando: {tipsterFilter} · Ver todos
                      </Button>
                    )}
                  </div>

                  {losingTipsters.length > 0 && (
                    <div className="audit-alert" role="status">
                      <AlertTriangle size={16} className="shrink-0" />
                      <span>
                        Fuga detectada:{" "}
                        <strong>{losingTipsters.map((t) => t.name).join(", ")}</strong> presenta ROI
                        negativo con al menos 5 pronósticos con cuota. Evalúa reducir unidades o
                        dejar de seguir esa fuente.
                      </span>
                    </div>
                  )}

                  <div className="audit-table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>TIPSTER / ESTRATEGIA</th>
                          <th>RESUELTOS</th>
                          <th>ACIERTO (WILSON 95%)</th>
                          <th>CUOTA MEDIA</th>
                          <th>BENEFICIO NETO</th>
                          <th>ROI</th>
                          <th>VEREDICTO</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tipsterAudit.map((row) => (
                          <tr key={row.name}>
                            <td>
                              <button
                                type="button"
                                className="font-semibold text-foreground hover:text-primary hover:underline"
                                onClick={() =>
                                  setTipsterFilter((prev) => (prev === row.name ? "all" : row.name))
                                }
                              >
                                {row.name}
                              </button>
                              <div className="quiet">{row.pending} pendientes</div>
                            </td>
                            <td className="font-mono">
                              {row.settled} ({row.wins}A-{row.losses}F)
                            </td>
                            <td className="font-mono">
                              {row.settled ? `${row.rate}%` : "—"}
                              {row.confidence && (
                                <span className="quiet ml-1">
                                  ({row.confidence[0]}–{row.confidence[1]}%)
                                </span>
                              )}
                            </td>
                            <td className="font-mono">
                              {row.averageOdds !== null ? `x${row.averageOdds}` : "—"}
                            </td>
                            <td
                              className={`font-mono font-medium ${
                                row.settledWithOdds > 0
                                  ? row.netProfit >= 0
                                    ? "text-success"
                                    : "text-destructive"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {row.settledWithOdds > 0
                                ? `${row.netProfit >= 0 ? "+" : ""}${row.netProfit} u`
                                : "—"}
                            </td>
                            <td
                              className={`font-mono font-medium ${
                                row.roiPercent !== null
                                  ? row.roiPercent >= 0
                                    ? "text-success"
                                    : "text-destructive"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {row.roiPercent !== null
                                ? `${row.roiPercent >= 0 ? "+" : ""}${row.roiPercent}%`
                                : "—"}
                            </td>
                            <td>
                              <span className={`audit-verdict ${row.verdict}`}>
                                {row.verdict === "profitable"
                                  ? "Rentable"
                                  : row.verdict === "losing"
                                    ? "Te quita dinero"
                                    : row.verdict === "small_sample"
                                      ? "Muestra pequeña"
                                      : "Sin cuotas"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {view === "stats" && (
                <section className="mb-8 border-y border-border py-6">
                  <h2 className="section-title">Incertidumbre de tu precisión</h2>
                  <p className="subtitle mt-3">
                    {stats.confidence
                      ? `Intervalo de Wilson al 95%: ${stats.confidence[0]}% – ${stats.confidence[1]}%. Basado en ${stats.settled.length} resultados.`
                      : "Necesitas resultados resueltos para estimar un intervalo."}{" "}
                    Una muestra pequeña tiene mayor incertidumbre. Esto describe tu historial, no la
                    probabilidad de ganar el próximo evento.
                  </p>
                </section>
              )}
              <section className="insight-band">
                <div className="insight-icon">
                  <Sparkles size={20} />
                </div>
                <div className="insight-copy">
                  <h3>Tu intuición, con una segunda opinión.</h3>
                  <p>
                    Consulta enfrentamientos y contrasta tus decisiones con fuentes reales y el
                    proveedor de IA que prefieras.
                  </p>
                </div>
                <Button asChild variant="outline" size="sm" className="min-h-[40px]">
                  <Link to="/explorar" activeProps={{ className: "" }}>
                    Explorar con IA <ArrowRight />
                  </Link>
                </Button>
              </section>
            </>
          )}

          {(view === "dashboard" || view === "history") && (
            <section>
              <div className="section-head flex-wrap">
                <h2 className="section-title">
                  {view === "dashboard" ? "Tu actividad reciente" : "Todos los pronósticos"}{" "}
                  <span className="quiet">{rows.length}</span>
                </h2>
                <div className="flex flex-wrap gap-2">
                  {view === "history" && (
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Exportar historial"
                      title="Exportar historial CSV"
                      onClick={exportRows}
                      disabled={!rows.length}
                      className="min-h-[40px] min-w-[40px]"
                    >
                      <Download />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => requireLogin(() => openNew())}
                    className="min-h-[40px]"
                  >
                    <Plus />
                    Nuevo pronóstico
                  </Button>
                </div>
              </div>

              <div className="history-toolbar">
                <div className="filter-tabs">
                  {[
                    { v: "all", l: "Todos" },
                    { v: "win", l: "Aciertos" },
                    { v: "loss", l: "Fallos" },
                    { v: "pending", l: "Pendientes" },
                  ].map((f) => (
                    <Button
                      key={f.v}
                      size="sm"
                      variant={filter === f.v ? "secondary" : "ghost"}
                      onClick={() => setFilter(f.v)}
                    >
                      {f.l}
                    </Button>
                  ))}
                </div>
                {view === "dashboard" && (
                  <Link
                    to="/historial"
                    activeProps={{ className: "" }}
                    className="quiet flex items-center gap-1 py-1"
                  >
                    Ver historial completo <ArrowRight size={12} />
                  </Link>
                )}
              </div>

              {/* Desktop & Tablet table */}
              <div className="desktop-history-table">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>ENFRENTAMIENTO / DECISIÓN</th>
                      <th>TU ELECCIÓN</th>
                      <th>CUOTA · UNIDADES</th>
                      <th>FECHA</th>
                      <th>RESULTADO</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.slice(0, view === "dashboard" ? 5 : shown.length).map((r) => {
                      const stakeUnit = r.stake ?? 1;
                      const net =
                        typeof r.odds === "number" && (r.outcome === "win" || r.outcome === "loss")
                          ? Math.round(
                              (r.outcome === "win" ? stakeUnit * (r.odds - 1) : -stakeUnit) * 100,
                            ) / 100
                          : null;
                      return (
                        <tr key={r.id}>
                          <td>
                            <div className="event-cell">
                              <span className="event-icon">
                                <Target />
                              </span>
                              <div>
                                <div className="event-name flex flex-wrap items-center gap-2">
                                  <span>{r.event_name}</span>
                                  {r._pendingSync && (
                                    <span className="pending-chip" title="Pendiente de sincronizar">
                                      <Clock size={11} /> Pendiente de envío
                                    </span>
                                  )}
                                </div>
                                <div className="quiet">
                                  {r.category} · {r.tipster?.trim() || "Propio"}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>{r.pick}</td>
                          <td className="font-mono text-xs">
                            {typeof r.odds === "number" || typeof r.stake === "number" ? (
                              <div className="flex flex-wrap items-center gap-2">
                                {typeof r.odds === "number" && <span>x{r.odds.toFixed(2)}</span>}
                                {typeof r.stake === "number" && (
                                  <span className="text-muted-foreground">{r.stake} u</span>
                                )}
                                {net !== null && (
                                  <span className={net >= 0 ? "text-success" : "text-destructive"}>
                                    {net >= 0 ? `+${net}` : net} u
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="quiet">—</span>
                            )}
                          </td>
                          <td className="text-muted-foreground">
                            {new Date(r.played_at).toLocaleDateString("es", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </td>
                          <td>
                            <select
                              aria-label={`Resultado de ${r.event_name}`}
                              className={`badge ${r.outcome}`}
                              value={r.outcome}
                              onChange={(e) =>
                                changeOutcome(r.id, e.target.value as "pending" | "win" | "loss")
                              }
                            >
                              <option value="pending">Pendiente</option>
                              <option value="win">Acierto</option>
                              <option value="loss">Fallo</option>
                            </select>
                          </td>
                          <td>
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Eliminar pronóstico"
                              aria-label={`Eliminar ${r.event_name}`}
                              onClick={() => setDeleteTarget(r)}
                              className="min-h-[40px] min-w-[40px]"
                            >
                              <Trash2 className="text-muted-foreground" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile card list (<= 760px) */}
              <div className="mobile-history-cards">
                {shown.slice(0, view === "dashboard" ? 5 : shown.length).map((r) => {
                  const stakeUnit = r.stake ?? 1;
                  const net =
                    typeof r.odds === "number" && (r.outcome === "win" || r.outcome === "loss")
                      ? Math.round(
                          (r.outcome === "win" ? stakeUnit * (r.odds - 1) : -stakeUnit) * 100,
                        ) / 100
                      : null;
                  return (
                    <article key={r.id} className="mobile-history-card">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="event-name text-sm">{r.event_name}</div>
                          <div className="quiet">
                            {r.category} · {r.tipster?.trim() || "Propio"} ·{" "}
                            {new Date(r.played_at).toLocaleDateString("es", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Eliminar pronóstico"
                          aria-label={`Eliminar ${r.event_name}`}
                          onClick={() => setDeleteTarget(r)}
                          className="min-h-[44px] min-w-[44px] shrink-0"
                        >
                          <Trash2 className="text-muted-foreground" size={16} />
                        </Button>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs text-foreground">
                          <span className="quiet mr-1">Elección:</span>
                          {r.pick}
                          {(typeof r.odds === "number" || typeof r.stake === "number") && (
                            <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                              {typeof r.odds === "number" ? `x${r.odds.toFixed(2)}` : ""}{" "}
                              {typeof r.stake === "number" ? `· ${r.stake} u` : ""}
                              {net !== null && (
                                <span
                                  className={`ml-1 ${net >= 0 ? "text-success" : "text-destructive"}`}
                                >
                                  ({net >= 0 ? `+${net}` : net} u)
                                </span>
                              )}
                            </span>
                          )}
                        </div>
                        <select
                          aria-label={`Resultado móvil de ${r.event_name}`}
                          className={`badge min-h-[38px] ${r.outcome}`}
                          value={r.outcome}
                          onChange={(e) =>
                            changeOutcome(r.id, e.target.value as "pending" | "win" | "loss")
                          }
                        >
                          <option value="pending">Pendiente</option>
                          <option value="win">Acierto</option>
                          <option value="loss">Fallo</option>
                        </select>
                      </div>
                      {r._pendingSync && (
                        <div className="mt-2">
                          <span className="pending-chip">
                            <Clock size={11} /> Pendiente de sincronizar
                          </span>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {!shown.length && (
                <div className="empty-history">
                  <Target />
                  <p>
                    {loadingHistory
                      ? "Cargando tu historial…"
                      : !user
                        ? "Tu primera decisión empieza aquí."
                        : categoryFilter !== "all"
                          ? `No hay pronósticos en "${categoryFilter}" para este periodo.`
                          : "Todavía no hay pronósticos en este periodo."}
                  </p>
                  <p className="quiet mt-2">
                    {!user
                      ? "Entra con Google para guardar tus pronósticos de forma privada."
                      : "Registra deportes, forex, acciones o cualquier categoría (incluso sin conexión)."}
                  </p>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    {categoryFilter !== "all" && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-[44px]"
                        onClick={() => setCategoryFilter("all")}
                      >
                        Ver todas las categorías
                      </Button>
                    )}
                    <Button
                      variant="link"
                      size="sm"
                      className="min-h-[44px]"
                      onClick={() => requireLogin(() => openNew())}
                    >
                      Registrar mi primer pronóstico <ArrowRight />
                    </Button>
                  </div>
                </div>
              )}
            </section>
          )}

          {view === "explore" && (
            <>
              {!isOnline && (
                <div className="offline-banner mb-5" role="status">
                  <WifiOff size={16} />
                  <span>
                    Sin conexión: la búsqueda web (Parallel) y el análisis con IA se activarán
                    automáticamente al recuperar internet. Puedes revisar tu historial y
                    estadísticas sin conexión.
                  </span>
                </div>
              )}

              <section
                className="llm-toolbar mb-5"
                aria-label="Configuración de búsqueda y proveedor de IA"
              >
                <div className="llm-toolbar-field">
                  <label className="field">
                    <span className="flex items-center justify-between gap-2 text-xs font-medium">
                      <span className="flex items-center gap-1.5">
                        <Tag size={13} className="text-primary" /> Categoría de búsqueda
                      </span>
                      <button
                        type="button"
                        className="text-[11px] text-primary hover:underline"
                        onClick={() => setAddingCatExplore((prev) => !prev)}
                      >
                        {addingCatExplore ? "Cancelar" : "+ Nueva categoría"}
                      </button>
                    </span>
                    <select
                      aria-label="Categoría de búsqueda"
                      value={searchCategory}
                      onChange={(e) => setSearchCategory(e.target.value)}
                    >
                      <option value="Todas">
                        Todas las categorías (Deportes, Forex, Acciones…)
                      </option>
                      {allCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </label>
                  {addingCatExplore && (
                    <div className="inline-category-add mt-2">
                      <input
                        className="search-input"
                        placeholder="Ej. Índices, Boxeo, Bonos…"
                        maxLength={60}
                        value={newCatExploreName}
                        onChange={(e) => setNewCatExploreName(e.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-[44px]"
                        onClick={() => {
                          const created = registerCategory(newCatExploreName);
                          if (created) {
                            setSearchCategory(created);
                            setNewCatExploreName("");
                            setAddingCatExplore(false);
                          }
                        }}
                      >
                        Agregar
                      </Button>
                    </div>
                  )}
                </div>
                <div className="llm-toolbar-field">
                  <label className="field">
                    <span className="flex items-center gap-1.5 text-xs font-medium">
                      <Cpu size={13} className="text-primary" /> Proveedor LLM
                    </span>
                    <select
                      aria-label="Proveedor LLM"
                      value={providerPref.provider}
                      onChange={(e) => updateProvider(e.target.value as LlmProviderId)}
                    >
                      {LLM_PROVIDERS.map((p) => {
                        const isLocal = hasUserProviderKey(userKeys, p.id);
                        const isServer = providerStatuses[p.id] === true;
                        return (
                          <option key={p.id} value={p.id}>
                            {p.label}
                            {isLocal
                              ? " (Tu clave)"
                              : isServer
                                ? " (Servidor)"
                                : providerStatuses[p.id] === false
                                  ? " (Sin clave)"
                                  : ""}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                </div>
                <div className="llm-toolbar-field">
                  <label className="field">
                    <span className="text-xs font-medium">Modelo</span>
                    <select
                      aria-label="Modelo LLM"
                      value={providerPref.model}
                      onChange={(e) => updateModel(e.target.value)}
                    >
                      {activeProviderMeta.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="llm-status-wrap">
                  <span className="llm-pill-status ready">
                    Solo eventos activos o próximos (sin partidos finalizados)
                  </span>
                  <span
                    className={`llm-pill-status ${
                      currentProviderConfigured === true
                        ? "ready"
                        : currentProviderConfigured === false
                          ? "missing"
                          : ""
                    }`}
                  >
                    {hasLocalProviderKey
                      ? "Proveedor conectado con tu API key"
                      : currentProviderConfigured === true
                        ? "Proveedor configurado en servidor"
                        : currentProviderConfigured === false
                          ? `Sin clave · Configúrala en Mi perfil o servidor`
                          : "Verificando disponibilidad"}
                  </span>
                  {effectiveParallelConfigured === false && (
                    <span className="llm-pill-status missing">
                      Parallel: falta PARALLEL_API_KEY
                    </span>
                  )}
                  <Link
                    to="/perfil"
                    activeProps={{ className: "" }}
                    className="llm-pill-status inline-flex items-center gap-1 hover:border-primary hover:text-foreground"
                  >
                    <KeyRound size={11} /> Configurar APIs en Mi perfil
                  </Link>
                </div>
              </section>

              <div className="quick-chips mb-3">
                {[
                  { label: "USDT/USD", cat: "Forex" },
                  { label: "Oro XAU/USD", cat: "Oro y materias primas" },
                  { label: "NVIDIA (NVDA)", cat: "Acciones" },
                  { label: "Bitcoin (BTC)", cat: "Cripto" },
                  { label: "Real Madrid próximo partido", cat: "Fútbol" },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="quick-chip"
                    onClick={() => {
                      setQueryText(preset.label);
                      setSearchCategory(preset.cat);
                    }}
                  >
                    {preset.label} · {preset.cat}
                  </button>
                ))}
              </div>

              <form onSubmit={doSearch} className="search-row">
                <input
                  className="search-input"
                  maxLength={200}
                  aria-label="Filtro opcional para eventos o mercados"
                  placeholder="Opcional: equipo, par o activo específico (ej. Real Madrid, USDT/USD)…"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                />
                <Button disabled={searching || !isOnline} type="submit" className="min-h-[44px]">
                  {searching ? <LoaderCircle className="animate-spin" /> : <Search />}
                  {searching ? "Buscando…" : "Buscar"}
                </Button>
              </form>

              {searchError && (
                <p role="alert" className="error-note mb-4">
                  {searchError}
                </p>
              )}

              {opportunities.length > 0 && (
                <section className="mb-6" aria-label="Oportunidades directas detectadas">
                  <div className="section-head mb-3">
                    <h2 className="section-title">
                      <Target className="text-primary" />
                      Oportunidades directas ({opportunities.length})
                    </h2>
                    <span className="quiet">Solo vigentes o próximos</span>
                  </div>
                  <div className="source-list">
                    {opportunities.map((opp) => (
                      <article key={opp.id} className="source-item opportunity-card">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="eyebrow">
                            {opp.category.toUpperCase()} · {opp.competitionOrMarket}
                          </span>
                          <span
                            className={`llm-pill-status ${opp.status === "live" || opp.status === "active_market" ? "ready" : ""}`}
                          >
                            {opp.statusLabel}
                          </span>
                        </div>
                        <h3 className="mt-2">{opp.title}</h3>
                        {opp.summary && <p>{opp.summary}</p>}
                        {opp.suggestedOptions.length > 0 && (
                          <div className="quick-chips mt-3">
                            {opp.suggestedOptions.map((option) => (
                              <button
                                key={option}
                                type="button"
                                className="quick-chip"
                                title={`Registrar ${opp.title} eligiendo ${option}`}
                                onClick={() =>
                                  requireLogin(() =>
                                    openNew(
                                      {
                                        title: opp.title,
                                        url: opp.sourceUrl,
                                        pick: option,
                                        playedAtIso: opp.playedAtIso,
                                      },
                                      opp.category,
                                    ),
                                  )
                                }
                              >
                                + {option}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="source-actions">
                          <Button
                            variant="default"
                            size="sm"
                            className="min-h-[40px]"
                            onClick={() =>
                              requireLogin(() =>
                                openNew(
                                  {
                                    title: opp.title,
                                    url: opp.sourceUrl,
                                    playedAtIso: opp.playedAtIso,
                                  },
                                  opp.category,
                                ),
                              )
                            }
                          >
                            <Plus />
                            Registrar ({opp.category})
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="min-h-[40px]"
                            disabled={analyzing || !isOnline}
                            onClick={() => doAnalyze(opp.title, "", opp.category)}
                          >
                            <Sparkles />
                            Analizar con {activeProviderMeta.label}
                          </Button>
                          <a
                            href={opp.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="quiet flex min-h-[40px] items-center gap-1"
                          >
                            Fuente <ExternalLink size={12} />
                          </a>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              )}

              {hasSearched && opportunities.length === 0 && sources.length > 0 && !searching && (
                <p className="subtitle mb-4 rounded-lg border border-border bg-card p-4 text-xs">
                  Las páginas encontradas no listaron un enfrentamiento próximo con hora sin
                  terminar. Escribe un equipo, liga o activo concreto arriba (ej. &ldquo;Champions
                  hoy&rdquo;, &ldquo;Real Madrid&rdquo;, &ldquo;USDT&rdquo;) o revisa las fuentes
                  limpias abajo.
                </p>
              )}

              {sources.length > 0 && (
                <details
                  open={opportunities.length === 0}
                  className="rounded-lg border border-border bg-card p-4"
                >
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                    Fuentes web consultadas ({sources.length})
                  </summary>
                  <div className="source-list mt-4">
                    {sources.map((s, i) => {
                      const targetCat =
                        searchCategory !== "Todas"
                          ? searchCategory
                          : inferCategoryFromText(
                              `${s.title} ${queryText}`,
                              allCategories[0] ?? "Fútbol",
                            );
                      return (
                        <article key={s.url} className="source-item">
                          <span className="eyebrow">
                            FUENTE {i + 1} · {targetCat.toUpperCase()} · {new URL(s.url).hostname}
                          </span>
                          <h3>{s.title}</h3>
                          <p>{s.excerpts.join(" · ").slice(0, 360)}</p>
                          <div className="source-actions">
                            <Button
                              variant="outline"
                              size="sm"
                              className="min-h-[40px]"
                              onClick={() => requireLogin(() => openNew(s, targetCat))}
                            >
                              <Plus />
                              Registrar ({targetCat})
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="min-h-[40px]"
                              disabled={analyzing || !isOnline}
                              onClick={() => doAnalyze(s.title, "", targetCat)}
                            >
                              <Sparkles />
                              Analizar con {activeProviderMeta.label}
                            </Button>
                            <a
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className="quiet flex min-h-[40px] items-center gap-1"
                            >
                              Consultar fuente <ExternalLink size={12} />
                            </a>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </details>
              )}

              {!opportunities.length && !sources.length && !searching && (
                <section className="border-y border-border py-12 text-center">
                  <Globe className="mx-auto mb-4 text-primary" size={30} />
                  <h2 className="section-title justify-center">
                    ¿Qué evento o mercado quieres evaluar?
                  </h2>
                  <p className="subtitle mt-3">
                    Elige una categoría y pulsa Buscar para extraer partidos próximos sin acabar,
                    divisas (USDT), acciones, cripto u oro listos para registrar.
                  </p>
                </section>
              )}

              {analyzing && (
                <p className="subtitle mt-6 flex items-center gap-2">
                  <LoaderCircle className="animate-spin" size={16} />
                  Analizando evidencia e historial con {activeProviderMeta.label}…
                </p>
              )}

              {analysis && (
                <section className="mt-8 border-t border-border pt-6">
                  <h2 className="section-title mb-4">
                    <Sparkles className="text-primary" />
                    Segunda perspectiva ({activeProviderMeta.label})
                  </h2>
                  <p className="analysis-text">{analysis}</p>
                </section>
              )}
            </>
          )}

          {view === "profile" &&
            (user ? (
              <div className="form-grid profile-form">
                <form className="form-grid" onSubmit={saveProfile}>
                  <div className="flex flex-wrap items-center gap-5">
                    {avatar ? (
                      <img className="profile-avatar" alt="Tu avatar" src={avatar} />
                    ) : (
                      <div className="profile-avatar grid place-items-center">
                        <UserRound size={35} />
                      </div>
                    )}
                    <label className="field">
                      Cambiar avatar (funciona sin conexión)
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={busy}
                        onChange={(e) => uploadAvatar(e.target.files?.[0])}
                      />
                    </label>
                  </div>
                  <label className="field">
                    Nombre visible
                    <input
                      value={displayName}
                      maxLength={80}
                      onChange={(e) => setDisplayName(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field">
                    Correo de Google
                    <input value={user.email ?? ""} disabled />
                  </label>
                  <div>
                    <Button disabled={busy} type="submit" className="min-h-[44px]">
                      {busy ? <LoaderCircle className="animate-spin" /> : <Check />}Guardar perfil
                    </Button>
                  </div>
                </form>

                <section
                  className="mt-4 border-t border-border pt-6"
                  aria-label="Plan y Suscripción Stripe"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="section-title mb-1">
                        <CreditCard className="text-primary" /> Plan y Suscripción
                      </h2>
                      <p className="subtitle">
                        Desbloquea lectura OCR Vision de tickets, auditoría completa de tipsters y
                        créditos de búsqueda en vivo con Stripe.
                      </p>
                    </div>
                    {billingStatus.hasCustomer && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-[40px]"
                        disabled={billingBusy !== null || !isOnline}
                        onClick={() => void handleOpenPortal()}
                      >
                        {billingBusy === "portal" ? (
                          <LoaderCircle className="animate-spin" size={15} />
                        ) : (
                          <ExternalLink size={15} />
                        )}
                        Administrar suscripción
                      </Button>
                    )}
                  </div>

                  {billingNotice && (
                    <p className="mt-3 text-xs text-primary" role="status">
                      {billingNotice}
                    </p>
                  )}

                  {!billingStatus.billingConfigured && (
                    <p className="quiet mt-3">
                      Pasarela Stripe lista para activarse: configura <code>STRIPE_SECRET_KEY</code>{" "}
                      y los Price IDs (<code>STRIPE_PRICE_*</code>) en las variables de entorno del
                      servidor para cobrar en producción o pruebas.
                    </p>
                  )}

                  <div className="billing-grid mt-4">
                    {PLAN_CATALOG.map((plan) => {
                      const isCurrent = billingStatus.activePlan === plan.id;
                      const paidPlanId = plan.id === "free" ? null : plan.id;
                      const isConfigured =
                        paidPlanId === null ? true : billingStatus.availablePlans[paidPlanId];
                      return (
                        <article key={plan.id} className={`plan-card ${isCurrent ? "active" : ""}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <strong className="text-sm font-bold">{plan.name}</strong>
                              <div className="quiet">{plan.description}</div>
                            </div>
                            {(isCurrent || plan.badge) && (
                              <span className={`llm-pill-status ${isCurrent ? "ready" : ""}`}>
                                {isCurrent ? "Tu plan actual" : plan.badge}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="plan-price">{plan.priceLabel}</span>{" "}
                            <span className="quiet">{plan.cadence}</span>
                          </div>
                          <ul className="plan-features">
                            {plan.features.map((feat) => (
                              <li key={feat}>
                                <Check size={13} className="mt-0.5 shrink-0 text-primary" />
                                <span>{feat}</span>
                              </li>
                            ))}
                          </ul>
                          <div className="mt-auto pt-2">
                            {paidPlanId === null ? (
                              <Button
                                type="button"
                                variant="outline"
                                className="w-full min-h-[42px]"
                                disabled
                              >
                                {isCurrent ? "Plan activo" : "Plan incluido"}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant={isCurrent ? "secondary" : "default"}
                                className="w-full min-h-[42px]"
                                disabled={isCurrent || billingBusy !== null || !isOnline}
                                onClick={() => void handleCheckout(paidPlanId)}
                              >
                                {billingBusy === paidPlanId ? (
                                  <LoaderCircle className="animate-spin" size={15} />
                                ) : (
                                  <CreditCard size={15} />
                                )}
                                {isCurrent
                                  ? "Activo en tu cuenta"
                                  : isConfigured
                                    ? `Elegir ${plan.name}`
                                    : `Activar ${plan.name} (Stripe)`}
                              </Button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>

                <section className="mt-4 border-t border-border pt-6">
                  <h2 className="section-title mb-2">
                    <Tag className="text-primary" /> Mis categorías
                  </h2>
                  <p className="subtitle mb-4">
                    Registra nuevas categorías para deportes, divisas, acciones o cualquier otro
                    mercado que quieras medir por aciertos y fallos.
                  </p>
                  <form
                    className="inline-category-add mb-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const created = registerCategory(newCatProfileName);
                      if (created) {
                        setNewCatProfileName("");
                        setMessage(`Categoría "${created}" registrada.`);
                      }
                    }}
                  >
                    <input
                      className="search-input"
                      placeholder="Nueva categoría (ej. Índices, Materias, eSports…)"
                      maxLength={60}
                      value={newCatProfileName}
                      onChange={(e) => setNewCatProfileName(e.target.value)}
                    />
                    <Button type="submit" className="min-h-[44px]">
                      <Plus size={15} /> Registrar
                    </Button>
                  </form>
                  <div className="category-manager-chips">
                    {allCategories.map((cat) => {
                      const isCustom = !DEFAULT_CATEGORIES.some(
                        (d) => d.toLowerCase() === cat.toLowerCase(),
                      );
                      return (
                        <span key={cat} className="category-chip">
                          <span>{cat}</span>
                          {isCustom && (
                            <button
                              type="button"
                              aria-label={`Eliminar categoría ${cat}`}
                              onClick={() => deleteCustomCategory(cat)}
                              className="text-muted-foreground hover:text-destructive"
                            >
                              <X size={13} />
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </section>
                <section
                  className="mt-4 border-t border-border pt-6"
                  aria-label="Ajustes de API Keys"
                >
                  <h2 className="section-title mb-2">
                    <KeyRound className="text-primary" /> Ajustes de APIs y Proveedores
                  </h2>
                  <p className="subtitle mb-4">
                    Conecta tus propias API keys para búsqueda web (Parallel) y proveedores de IA.
                    Se guardan solo en este navegador (localStorage) de forma privada para tu cuenta
                    y tienen prioridad sobre las claves del servidor.
                  </p>

                  <form className="form-grid" onSubmit={saveApiKeysSettings}>
                    <div className="api-provider-card">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <strong className="text-sm font-semibold">
                            Parallel Search (Búsqueda web en tiempo real)
                          </strong>
                          <div className="quiet">
                            <a
                              href={PROVIDER_KEY_URLS.parallel}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 hover:underline"
                            >
                              Obtener clave en platform.parallel.ai <ExternalLink size={11} />
                            </a>
                          </div>
                        </div>
                        <span
                          className={`llm-pill-status ${
                            apiKeysDraft.parallel?.trim() || parallelConfigured
                              ? "ready"
                              : "missing"
                          }`}
                        >
                          {apiKeysDraft.parallel?.trim()
                            ? "Tu clave"
                            : parallelConfigured
                              ? "Servidor"
                              : "Sin clave"}
                        </span>
                      </div>
                      <div className="api-key-input-wrap mt-3">
                        <input
                          type={revealedKeys["parallel"] ? "text" : "password"}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="Pega tu PARALLEL_API_KEY…"
                          aria-label="Parallel API Key"
                          value={apiKeysDraft.parallel ?? ""}
                          onChange={(e) =>
                            setApiKeysDraft((prev) => ({ ...prev, parallel: e.target.value }))
                          }
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label={revealedKeys["parallel"] ? "Ocultar clave" : "Mostrar clave"}
                          className="min-h-[44px] min-w-[44px]"
                          onClick={() => toggleRevealKey("parallel")}
                        >
                          {revealedKeys["parallel"] ? <EyeOff size={16} /> : <Eye size={16} />}
                        </Button>
                      </div>
                    </div>

                    <div className="api-settings-grid">
                      {LLM_PROVIDERS.map((p) => {
                        const isLocal = hasUserProviderKey(apiKeysDraft, p.id);
                        const isServer = providerStatuses[p.id] === true;
                        const isActive = providerPref.provider === p.id;
                        return (
                          <div key={p.id} className="api-provider-card">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <strong className="text-xs font-semibold">{p.label}</strong>
                                <div className="quiet truncate">
                                  <a
                                    href={PROVIDER_KEY_URLS[p.id]}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 hover:underline"
                                  >
                                    {p.envVars[0]} <ExternalLink size={10} />
                                  </a>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`llm-pill-status ${
                                    isLocal || isServer ? "ready" : "missing"
                                  }`}
                                >
                                  {isLocal ? "Tu clave" : isServer ? "Servidor" : "Sin clave"}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isActive ? "secondary" : "ghost"}
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() => {
                                    updateProvider(p.id);
                                    setApiKeysNotice(
                                      `${p.label} seleccionado como proveedor activo.`,
                                    );
                                  }}
                                >
                                  {isActive ? "Activo" : "Usar"}
                                </Button>
                              </div>
                            </div>

                            {p.id === "cloudflare" ? (
                              <div className="mt-3 grid gap-2">
                                <div className="api-key-input-wrap">
                                  <input
                                    type={revealedKeys["cf_token"] ? "text" : "password"}
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder="CLOUDFLARE_API_TOKEN"
                                    aria-label="Cloudflare API Token"
                                    value={apiKeysDraft.cloudflareToken ?? ""}
                                    onChange={(e) =>
                                      setApiKeysDraft((prev) => ({
                                        ...prev,
                                        cloudflareToken: e.target.value,
                                      }))
                                    }
                                  />
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    aria-label="Mostrar u ocultar token de Cloudflare"
                                    className="min-h-[44px] min-w-[44px]"
                                    onClick={() => toggleRevealKey("cf_token")}
                                  >
                                    {revealedKeys["cf_token"] ? (
                                      <EyeOff size={16} />
                                    ) : (
                                      <Eye size={16} />
                                    )}
                                  </Button>
                                </div>
                                <input
                                  className="search-input"
                                  type="text"
                                  autoComplete="off"
                                  spellCheck={false}
                                  placeholder="CLOUDFLARE_ACCOUNT_ID"
                                  aria-label="Cloudflare Account ID"
                                  value={apiKeysDraft.cloudflareAccountId ?? ""}
                                  onChange={(e) =>
                                    setApiKeysDraft((prev) => ({
                                      ...prev,
                                      cloudflareAccountId: e.target.value,
                                    }))
                                  }
                                />
                              </div>
                            ) : (
                              <div className="api-key-input-wrap mt-3">
                                <input
                                  type={revealedKeys[p.id] ? "text" : "password"}
                                  autoComplete="off"
                                  spellCheck={false}
                                  placeholder={`Pega tu clave de ${p.label}…`}
                                  aria-label={`API Key de ${p.label}`}
                                  value={apiKeysDraft[p.id] ?? ""}
                                  onChange={(e) =>
                                    setApiKeysDraft((prev) => ({
                                      ...prev,
                                      [p.id]: e.target.value,
                                    }))
                                  }
                                />
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon"
                                  aria-label={`Mostrar u ocultar clave de ${p.label}`}
                                  className="min-h-[44px] min-w-[44px]"
                                  onClick={() => toggleRevealKey(p.id)}
                                >
                                  {revealedKeys[p.id] ? <EyeOff size={16} /> : <Eye size={16} />}
                                </Button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {apiKeysNotice && (
                      <p className="text-xs text-primary" role="status">
                        {apiKeysNotice}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-3">
                      <Button type="submit" className="min-h-[44px]">
                        <Check size={16} /> Guardar ajustes de API
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-[44px]"
                        onClick={clearApiKeysSettings}
                      >
                        <Trash2 size={15} /> Borrar claves locales
                      </Button>
                    </div>
                  </form>
                </section>
              </div>
            ) : (
              <section className="border-y border-border py-10">
                <p className="subtitle mb-4">
                  Entra con tu cuenta de Google para acceder a tu historial privado, personalizar tu
                  perfil y guardar tus API keys en este dispositivo.
                </p>
                <Button onClick={() => setAuthOpen(true)} className="min-h-[44px]">
                  Continuar con Google <ArrowRight />
                </Button>
              </section>
            ))}

          <footer className="footer-note">
            <span className="flex items-center gap-2">
              <ShieldCheck size={12} />
              Tu historial es privado y se sincroniza automáticamente cuando hay conexión.
            </span>
            <span>
              Las rachas pasadas no garantizan resultados futuros. Juega con responsabilidad.
            </span>
          </footer>
        </main>
      </div>

      <OfflineIndicator
        pendingCount={pendingCount}
        syncing={syncing}
        onSyncNow={() => void syncPendingNow()}
      />

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent className="dialog-limit">
          <DialogTitle>Nuevo pronóstico</DialogTitle>
          <DialogDescription>
            Tu decisión, antes de conocer el resultado. Funciona incluso sin conexión.
          </DialogDescription>
          <form onSubmit={savePrediction} className="form-grid">
            <div className="ocr-box">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Camera size={14} className="text-primary" />
                  Leer captura de ticket con IA (OCR Vision)
                </div>
                <div className="quiet mt-0.5">
                  Sube una captura de Bet365, Caliente, Binance o Polymarket para autorrellenar.
                </div>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs font-medium hover:border-primary">
                {scanningTicket ? (
                  <LoaderCircle size={14} className="animate-spin text-primary" />
                ) : (
                  <Camera size={14} className="text-primary" />
                )}
                <span>{scanningTicket ? "Leyendo ticket…" : "Subir captura"}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  disabled={scanningTicket || !isOnline}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void handleScanTicket(file);
                  }}
                />
              </label>
            </div>
            {ticketOcrNotice && (
              <p className="text-xs text-primary" role="status">
                {ticketOcrNotice}
              </p>
            )}

            <label className="field">
              {isMarketCategory(draft.category)
                ? "Activo, par o escenario"
                : "Enfrentamiento o decisión"}
              <input
                required
                maxLength={300}
                placeholder={
                  isMarketCategory(draft.category)
                    ? "Ej. USDT/USD, Oro XAU/USD, NVIDIA (NVDA)"
                    : "Real Madrid vs. Barcelona"
                }
                value={draft.event_name}
                onChange={(e) => setDraft({ ...draft, event_name: e.target.value })}
              />
            </label>
            <div className="form-two">
              <label className="field">
                {isMarketCategory(draft.category)
                  ? "Tu pronóstico (ej. Sube / Baja)"
                  : "Tu elección"}
                <input
                  required
                  maxLength={200}
                  placeholder={
                    isMarketCategory(draft.category)
                      ? "Ej. USDT baja, Oro sube"
                      : "Gana Real Madrid"
                  }
                  value={draft.pick}
                  onChange={(e) => setDraft({ ...draft, pick: e.target.value })}
                />
                {isMarketCategory(draft.category) && (
                  <div className="quick-chips">
                    {["Sube", "Baja", "Lateral"].map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        className="quick-chip"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            pick: draft.event_name.trim()
                              ? `${draft.event_name.trim()} ${dir.toLowerCase()}`
                              : dir,
                          })
                        }
                      >
                        {dir}
                      </button>
                    ))}
                  </div>
                )}
              </label>
              <div className="field">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="modal-category-select">Categoría</label>
                  <button
                    type="button"
                    className="text-[11px] text-primary hover:underline"
                    onClick={() => setAddingCatModal((prev) => !prev)}
                  >
                    {addingCatModal ? "Cancelar" : "+ Nueva categoría"}
                  </button>
                </div>
                <select
                  id="modal-category-select"
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                >
                  {allCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                {addingCatModal && (
                  <div className="inline-category-add mt-1">
                    <input
                      placeholder="Nombre de categoría…"
                      maxLength={60}
                      value={newCatModalName}
                      onChange={(e) => setNewCatModalName(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-[44px]"
                      onClick={() => {
                        const created = registerCategory(newCatModalName);
                        if (created) {
                          setDraft({ ...draft, category: created });
                          setNewCatModalName("");
                          setAddingCatModal(false);
                        }
                      }}
                    >
                      Crear
                    </Button>
                  </div>
                )}
              </div>
            </div>
            <div className="form-two">
              <label className="field">
                Cuota decimal (opcional · ROI)
                <input
                  type="number"
                  step="0.01"
                  min="1.01"
                  max="1000"
                  placeholder="Ej. 1.85"
                  value={draft.odds}
                  onChange={(e) => setDraft({ ...draft, odds: e.target.value })}
                />
              </label>
              <label className="field">
                Unidades o importe (opcional)
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="1000000"
                  placeholder="Ej. 2 (por defecto 1 u)"
                  value={draft.stake}
                  onChange={(e) => setDraft({ ...draft, stake: e.target.value })}
                />
              </label>
            </div>
            <label className="field">
              Tipster o estrategia (para auditar rentabilidad)
              <input
                maxLength={80}
                placeholder="Ej. Propio, Canal VIP Fútbol, Estrategia Scalping…"
                value={draft.tipster}
                onChange={(e) => setDraft({ ...draft, tipster: e.target.value })}
              />
            </label>
            <div className="form-two">
              <label className="field">
                Fecha del evento
                <input
                  type="datetime-local"
                  required
                  value={draft.played_at}
                  onChange={(e) => setDraft({ ...draft, played_at: e.target.value })}
                />
              </label>
              <label className="field">
                Resultado
                <select
                  value={draft.outcome}
                  onChange={(e) =>
                    setDraft({ ...draft, outcome: e.target.value as "pending" | "win" | "loss" })
                  }
                >
                  <option value="pending">Pendiente</option>
                  <option value="win">Acierto</option>
                  <option value="loss">Fallo</option>
                </select>
              </label>
            </div>
            <label className="field">
              Notas
              <textarea
                maxLength={2000}
                placeholder="¿Por qué tomaste esta decisión?"
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
            </label>

            <div className="form-two">
              <label className="field">
                Proveedor LLM
                <select
                  value={providerPref.provider}
                  onChange={(e) => updateProvider(e.target.value as LlmProviderId)}
                >
                  {LLM_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Modelo
                <select value={providerPref.model} onChange={(e) => updateModel(e.target.value)}>
                  {activeProviderMeta.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={analyzing || draft.event_name.length < 2 || !isOnline}
              onClick={() => doAnalyze(draft.event_name, draft.pick, draft.category)}
              className="min-h-[44px]"
            >
              {!isOnline ? <CloudOff size={15} /> : <Sparkles size={15} />}
              {!isOnline
                ? "Análisis IA disponible al volver en línea"
                : analyzing
                  ? `Analizando con ${activeProviderMeta.label}…`
                  : `Pedir segunda opinión (${activeProviderMeta.label})`}
            </Button>

            {analysis && <p className="analysis-text">{analysis}</p>}
            {message && (
              <p role="alert" className="error-note">
                {message}
              </p>
            )}
            <Button disabled={busy} type="submit" className="min-h-[44px]">
              {busy ? <LoaderCircle className="animate-spin" /> : <Plus />}Guardar pronóstico
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="dialog-limit">
          <DialogTitle>Eliminar pronóstico</DialogTitle>
          <DialogDescription>
            ¿Seguro que quieres quitar &ldquo;{deleteTarget?.event_name}&rdquo; de tu historial?
          </DialogDescription>
          <div className="mt-2 flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={busy}
              className="min-h-[44px]"
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDeletePrediction()}
              disabled={busy}
              className="min-h-[44px]"
            >
              {busy ? <LoaderCircle className="animate-spin" /> : <Trash2 />}Eliminar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AuthDialog open={authOpen} onOpenChange={setAuthOpen} isOnline={isOnline} />
    </div>
  );
}

function Metric({
  label,
  value,
  foot,
  type = "",
  icon,
}: {
  label: string;
  value: string | number;
  foot: string;
  type?: string;
  icon: React.ReactNode;
}) {
  return (
    <article className={`metric ${type}`}>
      <div className="metric-label">
        {label}
        {icon}
      </div>
      <div className="metric-value">{value}</div>
      <p className="metric-foot">{foot}</p>
    </article>
  );
}

function Evolution({ points }: { points: { index: number; rate: number; date: string }[] }) {
  const coords = points
    .map(
      (p, i) =>
        `${45 + (points.length > 1 ? i / (points.length - 1) : 0.5) * 515},${180 - p.rate * 1.5}`,
    )
    .join(" ");
  return (
    <div className="chart">
      <svg viewBox="0 0 580 220" role="img" aria-label="Evolución de la tasa de acierto">
        <title>Precisión acumulada por pronóstico resuelto</title>
        {[0, 25, 50, 75, 100].map((p) => (
          <g key={p}>
            <line className="chart-grid" x1="45" x2="560" y1={180 - p * 1.5} y2={180 - p * 1.5} />
            <text className="chart-label" x="3" y={184 - p * 1.5}>
              {p}%
            </text>
          </g>
        ))}
        {points.length > 0 && (
          <>
            <polygon className="chart-area" points={`45,180 ${coords} 560,180`} />
            <polyline className="chart-line" points={coords} />
            {points.map((p, i) => (
              <circle
                key={i}
                cx={45 + (points.length > 1 ? i / (points.length - 1) : 0.5) * 515}
                cy={180 - p.rate * 1.5}
                r="3"
                className="fill-primary"
              >
                <title>
                  {p.index}: {p.rate}%
                </title>
              </circle>
            ))}
            <text className="chart-label" x="45" y="211">
              Primer resultado
            </text>
            <text className="chart-label" x="480" y="211">
              Más reciente
            </text>
          </>
        )}
      </svg>
      {!points.length && (
        <div className="empty-chart">
          <TrendingUp />
          <span>Tu evolución comienza con el primer resultado</span>
          <span className="quiet">Sin datos inventados. Solo tus decisiones.</span>
        </div>
      )}
    </div>
  );
}

function AuthDialog({
  open,
  onOpenChange,
  isOnline,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  isOnline: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [redirectBlocked, setRedirectBlocked] = useState(false);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [tabSession, setTabSession] = useState<GoogleTabAuthSession | null>(null);
  const [waitingTabAuth, setWaitingTabAuth] = useState(false);
  const [showDebug, setShowDebug] = useState(false);
  const [debugLogs, setDebugLogs] = useState<string[]>([]);
  const [debugCopied, setDebugCopied] = useState(false);
  const tabAttemptRef = useRef(0);
  const { user } = useRachaAuth();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const standalone =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      (window.navigator as { standalone?: boolean }).standalone === true;
    setIsStandalonePwa(standalone);
    const refreshLogs = () => setDebugLogs(getAuthDebugLogs());
    refreshLogs();
    window.addEventListener("racha:auth-debug", refreshLogs);
    return () => window.removeEventListener("racha:auth-debug", refreshLogs);
  }, []);

  useEffect(() => {
    if (!open) return;
    prewarmGoogleAuth();
    setTabSession(createGoogleTabAuthSession());
    pushAuthDebug("dialog:open", {
      isOnline,
      isStandalonePwa,
      authDomain: resolvedAuthDomain,
      host: typeof window !== "undefined" ? window.location.host : "",
    });
    if (typeof window !== "undefined") {
      const blocked = window.sessionStorage.getItem(REDIRECT_STORAGE_BLOCKED_KEY);
      if (blocked) {
        setRedirectBlocked(true);
        setShowDebug(true);
        setError(
          "El navegador bloqueó las cookies de terceros al volver de Google. Pulsa «Abrir Google en nueva pestaña» para iniciar sesión sin bloqueador ni cookies de terceros.",
        );
      }
    }
  }, [open, isOnline, isStandalonePwa]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onBlocked = () => {
      setRedirectBlocked(true);
      setTabSession((prev) => prev ?? createGoogleTabAuthSession());
      setShowDebug(true);
      setError(
        "El navegador bloqueó las cookies de terceros al volver de Google. Pulsa «Abrir Google en nueva pestaña» para iniciar sesión sin bloqueador ni cookies de terceros.",
      );
    };
    window.addEventListener("racha:redirect-storage-blocked", onBlocked);
    return () => window.removeEventListener("racha:redirect-storage-blocked", onBlocked);
  }, []);

  useEffect(() => {
    if (user) {
      setPopupBlocked(false);
      setRedirectBlocked(false);
      setWaitingTabAuth(false);
      setError("");
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem(REDIRECT_STORAGE_BLOCKED_KEY);
      }
      onOpenChange(false);
    }
  }, [user, onOpenChange]);

  async function handleGoogleLogin() {
    if (!isOnline) {
      setError("Necesitas conexión la primera vez para iniciar sesión con Google.");
      return;
    }
    pushAuthDebug("dialog:click-popup", {
      isStandalonePwa,
      authDomain: resolvedAuthDomain,
    });
    // Launch popup immediately inside click call stack before scheduling React state transitions.
    const popupPromise = signInWithGoogle();
    setError("");
    setPopupBlocked(false);
    setBusy(true);
    try {
      await popupPromise;
      onOpenChange(false);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      setShowDebug(true);
      pushAuthDebug("dialog:popup-catch", {
        code,
        message: err instanceof Error ? err.message : String(err),
      });
      console.error("[Racha Auth popup]", { code, authDomain: resolvedAuthDomain }, err);
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setError("Se cerró la ventana de Google antes de completar el acceso.");
      } else if (
        code === "auth/popup-blocked" ||
        code === "auth/operation-not-supported-in-this-environment"
      ) {
        setPopupBlocked(true);
        setTabSession((prev) => prev ?? createGoogleTabAuthSession());
        setError(
          "El navegador bloqueó la ventana emergente. Usa «Abrir Google en nueva pestaña» (sin bloqueador de popups).",
        );
      } else if (code === "auth/network-request-failed") {
        setError("Sin conexión de red. Verifica tu internet e inténtalo nuevamente.");
      } else if (code === "auth/unauthorized-domain") {
        setError(
          `Este dominio (${typeof window !== "undefined" ? window.location.hostname : ""}) no está autorizado en Firebase Authentication.`,
        );
      } else {
        setError("No se pudo iniciar sesión con Google. Inténtalo nuevamente.");
      }
    } finally {
      setBusy(false);
    }
  }

  function handleGoogleTabClick(eventId: string) {
    if (!isOnline) {
      setError("Necesitas conexión la primera vez para iniciar sesión con Google.");
      return;
    }
    const attemptId = ++tabAttemptRef.current;
    pushAuthDebug("dialog:click-tab", { eventId, authDomain: resolvedAuthDomain });
    setError("");
    setWaitingTabAuth(true);
    // Rotate the link eventId only after the browser dispatches navigation on the clicked <a>.
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        setTabSession(createGoogleTabAuthSession());
      }, 150);
    }
    void signInWithGoogleTab(eventId)
      .then(() => {
        if (tabAttemptRef.current !== attemptId) return;
        setWaitingTabAuth(false);
        onOpenChange(false);
      })
      .catch((err) => {
        if (tabAttemptRef.current !== attemptId) return;
        setWaitingTabAuth(false);
        const code = (err as { code?: string })?.code ?? "";
        if (code === "auth/cancelled-popup-request") return;
        setShowDebug(true);
        pushAuthDebug("dialog:tab-catch", {
          code,
          message: err instanceof Error ? err.message : String(err),
        });
        if (code === "auth/unauthorized-domain") {
          setError(
            `Este dominio (${typeof window !== "undefined" ? window.location.hostname : ""}) no está autorizado en Firebase Authentication.`,
          );
        } else if (code === "auth/network-request-failed") {
          setError("Sin conexión de red. Verifica tu internet e inténtalo nuevamente.");
        } else {
          setError(
            "No se pudo completar el acceso desde la nueva pestaña. Verifica las líneas de debug o vuelve a intentarlo.",
          );
        }
      });
  }

  async function handleGoogleRedirectLogin() {
    if (!isOnline) {
      setError("Necesitas conexión la primera vez para iniciar sesión con Google.");
      return;
    }
    pushAuthDebug("dialog:click-redirect", { authDomain: resolvedAuthDomain });
    setError("");
    setBusy(true);
    try {
      await signInWithGoogleRedirect();
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      pushAuthDebug("dialog:redirect-catch", {
        code,
        message: err instanceof Error ? err.message : String(err),
      });
      console.error("[Racha Auth redirect]", { code, authDomain: resolvedAuthDomain }, err);
      if (code === "auth/unauthorized-domain") {
        setError(
          `Este dominio (${typeof window !== "undefined" ? window.location.hostname : ""}) no está autorizado en Firebase Authentication.`,
        );
      } else {
        setError("No se pudo abrir la redirección con Google. Inténtalo nuevamente.");
      }
      setBusy(false);
    }
  }

  async function handleCopyDebug() {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const text = debugLogs.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setDebugCopied(true);
      window.setTimeout(() => setDebugCopied(false), 1800);
    } catch {
      // Ignore clipboard write restrictions.
    }
  }

  const showFallbackOptions = popupBlocked || redirectBlocked || isStandalonePwa;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="dialog-limit">
        <DialogTitle>Tu historial privado</DialogTitle>
        <DialogDescription>
          Inicia sesión con tu cuenta de Google para proteger y sincronizar tus pronósticos entre
          computador, tableta y móvil.
        </DialogDescription>
        <div className="form-grid">
          <Button
            className="provider-button google-button min-h-[46px]"
            variant="outline"
            disabled={busy || !isOnline}
            onClick={() => void handleGoogleLogin()}
          >
            <GoogleMark />
            {busy ? "Conectando con Google…" : "Continuar con Google"}
          </Button>
          {showFallbackOptions && tabSession && isOnline && (
            <Button asChild className="min-h-[46px]">
              <a
                href={tabSession.url}
                target="_blank"
                rel="opener"
                onClick={() => handleGoogleTabClick(tabSession.eventId)}
              >
                <ExternalLink size={16} />
                Abrir Google en nueva pestaña (sin bloqueador)
              </a>
            </Button>
          )}
          {waitingTabAuth && (
            <p
              role="status"
              className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground"
            >
              <LoaderCircle size={14} className="shrink-0 animate-spin text-primary" />
              <span>
                Completa el acceso en la nueva pestaña de Google; esta pantalla iniciará sesión
                automáticamente.
              </span>
            </p>
          )}
          {showFallbackOptions && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={busy || !isOnline}
              onClick={() => void handleGoogleRedirectLogin()}
            >
              Redirección en esta misma pestaña (alternativa)
            </Button>
          )}
          {!isOnline && (
            <p role="status" className="subtitle">
              Sin conexión en este momento. Conéctate a internet para iniciar sesión con Google.
            </p>
          )}
          {error && (
            <p role="alert" className="error-note">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => setShowDebug((v) => !v)}
            >
              {showDebug ? "Ocultar líneas de debug" : "Ver líneas de debug"}
            </button>
            {showDebug && debugLogs.length > 0 && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => void handleCopyDebug()}
                >
                  {debugCopied ? "Copiado" : "Copiar debug"}
                </button>
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => clearAuthDebugLogs()}
                >
                  Limpiar
                </button>
              </div>
            )}
          </div>
          {showDebug && (
            <pre className="max-h-44 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap break-all">
              {debugLogs.length > 0 ? debugLogs.join("\n") : "Sin eventos de debug todavía."}
            </pre>
          )}
          <div className="quiet flex items-center gap-2 border-t border-border pt-3">
            <ShieldCheck size={14} className="shrink-0 text-primary" />
            <span>
              Tus datos solo son accesibles con tu cuenta verificada y se guardan en caché local
              para uso sin conexión.
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
