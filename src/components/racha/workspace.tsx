import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronRight,
  CloudOff,
  Clock,
  Cpu,
  Download,
  ExternalLink,
  Flame,
  Globe,
  History,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  TrendingUp,
  UserRound,
  WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { signInWithGoogle, signOutFirebase } from "@/lib/firebase/client";
import { analyzePrediction, getLlmProvidersStatus, searchEvents } from "@/lib/racha/ai.functions";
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
import { LLM_PROVIDERS, PROVIDER_PREF_KEY, type LlmProviderId } from "@/lib/racha/providers";
import { calculateStats } from "@/lib/racha/statistics";
import { useRachaAuth } from "./auth-context";
import { GoogleMark } from "./google-mark";
import { OfflineIndicator, PWAInstallButton, useOnlineStatus } from "./pwa-controls";

type View = "dashboard" | "history" | "stats" | "explore" | "profile";

type Source = {
  title: string;
  url: string;
  excerpts: string[];
  publish_date?: string | null | undefined;
};

interface ProviderPref {
  provider: LlmProviderId;
  model: string;
}

const titles: Record<View, string> = {
  dashboard: "Tu suerte, en números.",
  history: "Tu historial.",
  stats: "El patrón detrás de la racha.",
  explore: "El próximo enfrentamiento.",
  profile: "Tu perfil.",
};

const nav = [
  { to: "/", label: "Resumen", icon: LayoutDashboard, view: "dashboard" },
  { to: "/historial", label: "Historial", icon: History, view: "history" },
  { to: "/estadisticas", label: "Estadísticas", icon: BarChart3, view: "stats" },
  { to: "/explorar", label: "Explorar con IA", icon: Sparkles, view: "explore" },
  { to: "/perfil", label: "Mi perfil", icon: UserRound, view: "profile" },
] as const;

function readInitialProviderPref(): ProviderPref {
  const defaultMeta = LLM_PROVIDERS[0]!;
  if (typeof window === "undefined") {
    return { provider: defaultMeta.id, model: defaultMeta.defaultModel };
  }
  try {
    const raw = window.localStorage.getItem(PROVIDER_PREF_KEY);
    if (!raw) return { provider: defaultMeta.id, model: defaultMeta.defaultModel };
    const parsed = JSON.parse(raw) as Partial<ProviderPref>;
    const matched = LLM_PROVIDERS.find((p) => p.id === parsed.provider) ?? defaultMeta;
    const model =
      typeof parsed.model === "string" && parsed.model.trim() ? parsed.model : matched.defaultModel;
    return { provider: matched.id, model };
  } catch {
    return { provider: defaultMeta.id, model: defaultMeta.defaultModel };
  }
}

export function Workspace({ view = "dashboard" }: { view?: View }) {
  const { user, ready } = useRachaAuth();
  const isOnline = useOnlineStatus();

  const [authOpen, setAuthOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PredictionRecord | null>(null);
  const [period, setPeriod] = useState("all");
  const [filter, setFilter] = useState("all");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const [avatar, setAvatar] = useState("");
  const [displayName, setDisplayName] = useState("");

  const [draft, setDraft] = useState<{
    event_name: string;
    pick: string;
    category: string;
    played_at: string;
    outcome: "pending" | "win" | "loss";
    notes: string;
    source_url: string;
  }>({
    event_name: "",
    pick: "",
    category: "Fútbol",
    played_at: "",
    outcome: "pending",
    notes: "",
    source_url: "",
  });

  const [queryText, setQueryText] = useState("");
  const [sources, setSources] = useState<Source[]>([]);
  const [analysis, setAnalysis] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");

  const [providerPref, setProviderPref] = useState<ProviderPref>(() => readInitialProviderPref());
  const [providerStatuses, setProviderStatuses] = useState<Record<string, boolean>>({});
  const [parallelConfigured, setParallelConfigured] = useState<boolean | null>(null);

  const search = useServerFn(searchEvents);
  const analyze = useServerFn(analyzePrediction);
  const loadProvidersStatus = useServerFn(getLlmProvidersStatus);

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

  // Fetch provider configuration availability from server when online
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
    return () => {
      active = false;
    };
  }, [isOnline, loadProvidersStatus]);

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

  const rows = useMemo(() => {
    if (period === "all") return predictions;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - Number(period));
    return predictions.filter((r) => new Date(r.played_at) >= cutoff);
  }, [predictions, period]);

  const stats = useMemo(() => calculateStats(rows), [rows]);
  const shown = useMemo(
    () => rows.filter((r) => filter === "all" || r.outcome === filter),
    [rows, filter],
  );
  const name = displayName || user?.displayName || "Tu cuenta";

  function requireLogin(action: () => void) {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    action();
  }

  function openNew(source?: Source) {
    setMessage("");
    const date = new Date();
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    setDraft({
      event_name: source?.title ?? "",
      pick: "",
      category: "Fútbol",
      played_at: date.toISOString().slice(0, 16),
      outcome: "pending",
      notes: "",
      source_url: source?.url ?? "",
    });
    setNewOpen(true);
  }

  async function savePrediction(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setMessage("");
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
      const result = await search({ data: { query: queryText } });
      setSources(result.sources);
      setSearchError(
        result.error ??
          (result.warnings.length
            ? "La búsqueda devolvió advertencias; verifica las fechas en las fuentes."
            : ""),
      );
    } catch {
      setSearchError("No se pudo consultar Parallel. Conservamos tu búsqueda.");
    } finally {
      setSearching(false);
    }
  }

  async function doAnalyze(event: string, pick: string) {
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
          sources,
          provider: providerPref.provider,
          model: providerPref.model,
          history: recentHistory,
        },
      });
      setAnalysis(result.text);
    } catch {
      setAnalysis("No se pudo obtener el análisis. Inténtalo más tarde.");
    } finally {
      setAnalyzing(false);
    }
  }

  function exportRows() {
    const esc = (s: string) => `"${s.replaceAll('"', '""')}"`;
    const csv = [
      "Fecha,Evento,Categoría,Elección,Resultado,Notas",
      ...rows.map((r) =>
        [
          r.played_at,
          r.event_name,
          r.category,
          r.pick,
          r.outcome === "win" ? "Acierto" : r.outcome === "loss" ? "Fallo" : "Pendiente",
          r.notes ?? "",
        ]
          .map(esc)
          .join(","),
      ),
    ].join("\n");
    const url = URL.createObjectURL(
      new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "racha-historial.csv";
    a.click();
    URL.revokeObjectURL(url);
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

  const currentProviderConfigured = providerStatuses[providerPref.provider];

  return (
    <div className="racha-layout">
      <aside className="racha-sidebar" aria-label="Navegación principal">
        <Link to="/" className="brand">
          <span className="brand-symbol">
            <Activity size={24} />
          </span>
          racha<span className="text-primary">.</span>
        </Link>
        <div className="nav-label">TU ESPACIO</div>
        <nav>
          {nav.map((n) => (
            <Link key={n.view} to={n.to} className={`nav-item ${view === n.view ? "active" : ""}`}>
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
          <div className="nav-item">
            <Activity />
            <span>Racha · PWA</span>
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="topbar">
          <Link to="/" className="brand mobile-brand">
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
                <Link to="/perfil" title={name} className="inline-flex min-h-[40px] items-center">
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
                    ? "Todas tus decisiones, ordenadas por fecha."
                    : view === "stats"
                      ? "Resultados reales. Sin promesas de suerte."
                      : view === "explore"
                        ? "Encuentra partidos con Parallel y contrasta con el modelo de IA que elijas."
                        : "Un nombre y una imagen que te representen."}
              </p>
            </div>
            {view !== "explore" && view !== "profile" && (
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
                  <Link to="/explorar">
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
                  <Link to="/historial" className="quiet flex items-center gap-1 py-1">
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
                      <th>FECHA</th>
                      <th>RESULTADO</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.slice(0, view === "dashboard" ? 5 : shown.length).map((r) => (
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
                              <div className="quiet">{r.category}</div>
                            </div>
                          </div>
                        </td>
                        <td>{r.pick}</td>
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
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile card list (<= 760px) */}
              <div className="mobile-history-cards">
                {shown.slice(0, view === "dashboard" ? 5 : shown.length).map((r) => (
                  <article key={r.id} className="mobile-history-card">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="event-name text-sm">{r.event_name}</div>
                        <div className="quiet">
                          {r.category} ·{" "}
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
                ))}
              </div>

              {!shown.length && (
                <div className="empty-history">
                  <Target />
                  <p>
                    {loadingHistory
                      ? "Cargando tu historial…"
                      : !user
                        ? "Tu primera decisión empieza aquí."
                        : "Todavía no hay pronósticos en este periodo."}
                  </p>
                  <p className="quiet mt-2">
                    {!user
                      ? "Entra con Google para guardar tus pronósticos de forma privada."
                      : "Registra un pronóstico (incluso sin conexión) y añade su resultado luego."}
                  </p>
                  <Button
                    variant="link"
                    size="sm"
                    className="mt-3 min-h-[44px]"
                    onClick={() => requireLogin(() => openNew())}
                  >
                    Registrar mi primer pronóstico <ArrowRight />
                  </Button>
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

              <section className="llm-toolbar mb-5" aria-label="Configuración de proveedor de IA">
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
                      {LLM_PROVIDERS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                          {providerStatuses[p.id] === true
                            ? " (Listo)"
                            : providerStatuses[p.id] === false
                              ? " (Sin clave)"
                              : ""}
                        </option>
                      ))}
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
                  <span
                    className={`llm-pill-status ${
                      currentProviderConfigured === true
                        ? "ready"
                        : currentProviderConfigured === false
                          ? "missing"
                          : ""
                    }`}
                  >
                    {currentProviderConfigured === true
                      ? "Proveedor configurado en servidor"
                      : currentProviderConfigured === false
                        ? `Requiere ${activeProviderMeta.envVars.join(" + ")} en el servidor`
                        : "Verificando disponibilidad"}
                  </span>
                  {parallelConfigured === false && (
                    <span className="llm-pill-status missing">
                      Parallel: falta PARALLEL_API_KEY
                    </span>
                  )}
                </div>
              </section>

              <form onSubmit={doSearch} className="search-row">
                <input
                  className="search-input"
                  required
                  minLength={3}
                  maxLength={200}
                  aria-label="Buscar enfrentamientos"
                  placeholder="Equipo, liga o enfrentamiento…"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                />
                <Button disabled={searching || !isOnline} type="submit" className="min-h-[44px]">
                  {searching ? <LoaderCircle className="animate-spin" /> : <Search />}
                  {searching ? "Consultando Parallel…" : "Buscar en la web"}
                </Button>
              </form>

              {searchError && (
                <p role="alert" className="error-note mb-4">
                  {searchError}
                </p>
              )}

              <div className="source-list">
                {sources.map((s, i) => (
                  <article key={s.url} className="source-item">
                    <span className="eyebrow">
                      FUENTE {i + 1} · {new URL(s.url).hostname}
                    </span>
                    <h3>{s.title}</h3>
                    <p>{s.excerpts.join(" ").slice(0, 550)}</p>
                    <div className="source-actions">
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-[40px]"
                        onClick={() => requireLogin(() => openNew(s))}
                      >
                        <Plus />
                        Registrar
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-[40px]"
                        disabled={analyzing || !isOnline}
                        onClick={() => doAnalyze(s.title, "")}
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
                ))}
              </div>

              {!sources.length && !searching && (
                <section className="border-y border-border py-12 text-center">
                  <Globe className="mx-auto mb-4 text-primary" size={30} />
                  <h2 className="section-title justify-center">
                    ¿Qué enfrentamiento tienes en mente?
                  </h2>
                  <p className="subtitle mt-3">
                    Fechas y contexto directo con Parallel, y análisis con el proveedor LLM que
                    elijas.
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
              <form className="form-grid profile-form" onSubmit={saveProfile}>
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
            ) : (
              <section className="border-y border-border py-10">
                <p className="subtitle mb-4">
                  Entra con tu cuenta de Google para acceder a tu historial privado y personalizar
                  tu perfil.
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
            <label className="field">
              Enfrentamiento o decisión
              <input
                required
                maxLength={300}
                placeholder="Real Madrid vs. Barcelona"
                value={draft.event_name}
                onChange={(e) => setDraft({ ...draft, event_name: e.target.value })}
              />
            </label>
            <div className="form-two">
              <label className="field">
                Tu elección
                <input
                  required
                  maxLength={200}
                  placeholder="Gana Real Madrid"
                  value={draft.pick}
                  onChange={(e) => setDraft({ ...draft, pick: e.target.value })}
                />
              </label>
              <label className="field">
                Categoría
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                >
                  {[
                    "Fútbol",
                    "Baloncesto",
                    "Tenis",
                    "Otro deporte",
                    "Apuesta",
                    "Decisión personal",
                  ].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
            </div>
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
              disabled={analyzing || draft.event_name.length < 3 || !isOnline}
              onClick={() => doAnalyze(draft.event_name, draft.pick)}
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
  const { user } = useRachaAuth();

  useEffect(() => {
    if (user) onOpenChange(false);
  }, [user, onOpenChange]);

  async function handleGoogleLogin() {
    if (!isOnline) {
      setError("Necesitas conexión la primera vez para iniciar sesión con Google.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await signInWithGoogle();
      onOpenChange(false);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setError("Se cerró la ventana de Google antes de completar el acceso.");
      } else if (code === "auth/popup-blocked") {
        setError("El navegador bloqueó la ventana de Google. Permite popups e inténtalo otra vez.");
      } else if (code === "auth/network-request-failed") {
        setError("Sin conexión de red. Verifica tu internet e inténtalo nuevamente.");
      } else if (code === "auth/unauthorized-domain") {
        setError("Este dominio no está autorizado en Firebase Authentication.");
      } else {
        setError("No se pudo iniciar sesión con Google. Inténtalo nuevamente.");
      }
    } finally {
      setBusy(false);
    }
  }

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
