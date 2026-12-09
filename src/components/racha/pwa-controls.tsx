import { useEffect, useState } from "react";
import { CloudOff, Download, RefreshCw, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return isOnline;
}

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={install}
        className="min-h-[40px] whitespace-nowrap shrink-0"
        title="Instalar aplicación"
      >
        <Download size={15} />
        <span className="hidden sm:inline">Instalar app</span>
      </Button>
    );
  }

  if (isIOS) {
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowIOSGuide(true)}
          className="min-h-[40px] whitespace-nowrap shrink-0"
          title="Instalar en iOS"
        >
          <Smartphone size={15} />
          <span className="hidden sm:inline">Instalar</span>
        </Button>

        <Dialog open={showIOSGuide} onOpenChange={setShowIOSGuide}>
          <DialogContent className="dialog-limit">
            <DialogTitle>Instalar Racha en iPhone / iPad</DialogTitle>
            <DialogDescription>Úsala como app nativa incluso sin conexión.</DialogDescription>
            <div className="form-grid text-sm text-muted-foreground">
              <p>
                1. Toca el botón <strong className="text-foreground">Compartir</strong> en la barra
                de Safari.
              </p>
              <p>
                2. Desliza hacia abajo y selecciona{" "}
                <strong className="text-foreground">Añadir a pantalla de inicio</strong>.
              </p>
              <Button onClick={() => setShowIOSGuide(false)}>Entendido</Button>
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return null;
}

export function OfflineIndicator({
  pendingCount,
  syncing,
  onSyncNow,
}: {
  pendingCount: number;
  syncing: boolean;
  onSyncNow?: () => void;
}) {
  const isOnline = useOnlineStatus();

  if (isOnline && pendingCount === 0 && !syncing) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed z-40 bottom-[76px] md:bottom-4 left-4 right-4 md:right-auto flex items-center justify-between md:justify-start gap-3 rounded-lg border px-3.5 py-2 text-xs shadow-lg backdrop-blur-md ${
        !isOnline
          ? "border-warning/40 bg-card/95 text-warning"
          : "border-primary/40 bg-card/95 text-primary"
      }`}
    >
      <div className="flex items-center gap-2">
        {!isOnline ? (
          <CloudOff size={15} className="shrink-0" />
        ) : (
          <RefreshCw size={15} className={`shrink-0 ${syncing ? "animate-spin" : ""}`} />
        )}
        <span>
          {!isOnline
            ? pendingCount > 0
              ? `Sin conexión · ${pendingCount} cambio${pendingCount === 1 ? "" : "s"} pendiente${pendingCount === 1 ? "" : "s"} de sincronizar`
              : "Modo sin conexión · Usando datos locales"
            : syncing
              ? "Sincronizando cambios pendientes…"
              : `${pendingCount} cambio${pendingCount === 1 ? "" : "s"} listo${pendingCount === 1 ? "" : "s"} para enviar`}
        </span>
      </div>
      {isOnline && pendingCount > 0 && !syncing && onSyncNow && (
        <Button size="sm" variant="outline" onClick={onSyncNow} className="h-7 px-2.5 text-xs">
          Sincronizar
        </Button>
      )}
    </div>
  );
}
