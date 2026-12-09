import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "@/lib/firebase/client";

export interface SourceRef {
  title: string;
  url: string;
}

export interface PredictionRecord {
  id: string;
  userId: string;
  event_name: string;
  category: string;
  pick: string;
  played_at: string;
  outcome: "pending" | "win" | "loss";
  odds?: number;
  stake?: number;
  tipster?: string;
  notes?: string;
  source_url?: string;
  ai_analysis?: string;
  ai_sources?: SourceRef[];
  created_at?: string;
  updated_at?: string;
  _pendingSync?: boolean;
}

export interface UserProfileRecord {
  userId: string;
  display_name: string;
  avatar_url?: string;
  email?: string;
  _pendingSync?: boolean;
}

export type SyncOperation =
  | {
      id: string;
      type: "create_prediction";
      docId: string;
      payload: Omit<PredictionRecord, "id" | "_pendingSync" | "created_at" | "updated_at">;
      createdAt: number;
    }
  | {
      id: string;
      type: "update_outcome";
      docId: string;
      outcome: "pending" | "win" | "loss";
      createdAt: number;
    }
  | {
      id: string;
      type: "delete_prediction";
      docId: string;
      createdAt: number;
    }
  | {
      id: string;
      type: "upsert_profile";
      payload: {
        display_name: string;
        avatar_url?: string;
        email?: string;
      };
      createdAt: number;
    };

const CACHE_PREDICTIONS_PREFIX = "racha_predictions_v2_";
const CACHE_PROFILE_PREFIX = "racha_profile_v2_";
const QUEUE_PREFIX = "racha_sync_queue_v2_";

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedPredictions(userId: string): PredictionRecord[] {
  return safeReadJson<PredictionRecord[]>(`${CACHE_PREDICTIONS_PREFIX}${userId}`, []);
}

export function setCachedPredictions(userId: string, rows: PredictionRecord[]) {
  safeWriteJson(`${CACHE_PREDICTIONS_PREFIX}${userId}`, rows);
}

export function getCachedProfile(userId: string): UserProfileRecord | null {
  return safeReadJson<UserProfileRecord | null>(`${CACHE_PROFILE_PREFIX}${userId}`, null);
}

export function setCachedProfile(userId: string, profile: UserProfileRecord | null) {
  safeWriteJson(`${CACHE_PROFILE_PREFIX}${userId}`, profile);
}

export function getSyncQueue(userId: string): SyncOperation[] {
  return safeReadJson<SyncOperation[]>(`${QUEUE_PREFIX}${userId}`, []);
}

function saveSyncQueue(userId: string, ops: SyncOperation[]) {
  safeWriteJson(`${QUEUE_PREFIX}${userId}`, ops);
}

export function enqueueSyncOp(userId: string, op: SyncOperation) {
  const queue = getSyncQueue(userId);
  // Coalesce repeated outcome updates or profile updates for the same doc
  const filtered = queue.filter((existing) => {
    if (op.type === "update_outcome" && existing.type === "update_outcome") {
      return existing.docId !== op.docId;
    }
    if (op.type === "upsert_profile" && existing.type === "upsert_profile") {
      return false;
    }
    return true;
  });
  filtered.push(op);
  saveSyncQueue(userId, filtered);
}

export function applyQueueToPredictions(
  baseRows: PredictionRecord[],
  queue: SyncOperation[],
): PredictionRecord[] {
  const map = new Map<string, PredictionRecord>(baseRows.map((r) => [r.id, r]));
  for (const op of queue) {
    if (op.type === "create_prediction") {
      map.set(op.docId, {
        ...op.payload,
        id: op.docId,
        created_at: new Date(op.createdAt).toISOString(),
        updated_at: new Date(op.createdAt).toISOString(),
        _pendingSync: true,
      });
    } else if (op.type === "update_outcome") {
      const existing = map.get(op.docId);
      if (existing) {
        map.set(op.docId, {
          ...existing,
          outcome: op.outcome,
          updated_at: new Date(op.createdAt).toISOString(),
          _pendingSync: true,
        });
      }
    } else if (op.type === "delete_prediction") {
      map.delete(op.docId);
    }
  }
  return [...map.values()].sort((a, b) => b.played_at.localeCompare(a.played_at));
}

function toIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === "string") return value;
  return undefined;
}

export function sanitizePredictionPayload(
  userId: string,
  draft: {
    event_name: string;
    category: string;
    pick: string;
    played_at: string;
    outcome: "pending" | "win" | "loss";
    odds?: number;
    stake?: number;
    tipster?: string;
    notes?: string;
    source_url?: string;
    ai_analysis?: string;
    ai_sources?: SourceRef[];
  },
) {
  const cleanSources = (draft.ai_sources ?? [])
    .filter((s) => s.title.trim() && s.url.trim())
    .slice(0, 5)
    .map((s) => ({
      title: s.title.trim().slice(0, 300),
      url: s.url.trim().slice(0, 1000),
    }));

  const payload: Record<string, unknown> = {
    userId,
    event_name: draft.event_name.trim().slice(0, 300),
    category: draft.category.trim().slice(0, 60) || "Fútbol",
    pick: draft.pick.trim().slice(0, 200),
    played_at: draft.played_at.slice(0, 64),
    outcome: draft.outcome,
  };

  if (typeof draft.odds === "number" && Number.isFinite(draft.odds)) {
    const safeOdds = Math.round(draft.odds * 1000) / 1000;
    if (safeOdds >= 1.01 && safeOdds <= 1000) {
      payload["odds"] = safeOdds;
    }
  }
  if (typeof draft.stake === "number" && Number.isFinite(draft.stake)) {
    const safeStake = Math.round(draft.stake * 100) / 100;
    if (safeStake >= 0.01 && safeStake <= 1000000) {
      payload["stake"] = safeStake;
    }
  }
  if (draft.tipster && draft.tipster.trim()) {
    payload["tipster"] = draft.tipster.trim().slice(0, 80);
  }
  if (draft.notes && draft.notes.trim()) {
    payload["notes"] = draft.notes.trim().slice(0, 2000);
  }
  if (draft.source_url && draft.source_url.trim()) {
    payload["source_url"] = draft.source_url.trim().slice(0, 1000);
  }
  if (draft.ai_analysis && draft.ai_analysis.trim()) {
    payload["ai_analysis"] = draft.ai_analysis.trim().slice(0, 5000);
  }
  if (cleanSources.length > 0) {
    payload["ai_sources"] = cleanSources;
  }
  return payload;
}

export function subscribeUserPredictions(
  userId: string,
  onData: (rows: PredictionRecord[]) => void,
  onError: (err: Error) => void,
) {
  const path = "predictions";
  const q = query(
    collection(db, path),
    where("userId", "==", userId),
    orderBy("played_at", "desc"),
    limit(500),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const serverRows: PredictionRecord[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        const row: PredictionRecord = {
          id: docSnap.id,
          userId: String(d["userId"] ?? userId),
          event_name: String(d["event_name"] ?? ""),
          category: String(d["category"] ?? "Fútbol"),
          pick: String(d["pick"] ?? ""),
          played_at: String(d["played_at"] ?? ""),
          outcome: (d["outcome"] as "pending" | "win" | "loss") ?? "pending",
        };
        if (typeof d["odds"] === "number" && Number.isFinite(d["odds"])) row.odds = d["odds"];
        if (typeof d["stake"] === "number" && Number.isFinite(d["stake"])) row.stake = d["stake"];
        if (typeof d["tipster"] === "string") row.tipster = d["tipster"];
        if (typeof d["notes"] === "string") row.notes = d["notes"];
        if (typeof d["source_url"] === "string") row.source_url = d["source_url"];
        if (typeof d["ai_analysis"] === "string") row.ai_analysis = d["ai_analysis"];
        if (Array.isArray(d["ai_sources"])) row.ai_sources = d["ai_sources"] as SourceRef[];
        const createdIso = toIso(d["created_at"]);
        if (createdIso) row.created_at = createdIso;
        const updatedIso = toIso(d["updated_at"]);
        if (updatedIso) row.updated_at = updatedIso;
        if (snapshot.metadata.hasPendingWrites) row._pendingSync = true;
        return row;
      });
      setCachedPredictions(userId, serverRows);
      const merged = applyQueueToPredictions(serverRows, getSyncQueue(userId));
      onData(merged);
    },
    (error) => {
      onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error logged by handleFirestoreError
      }
    },
  );
}

export async function createPredictionRecord(
  userId: string,
  draft: Omit<PredictionRecord, "id" | "userId" | "_pendingSync" | "created_at" | "updated_at">,
): Promise<string> {
  const docId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, "")
      : `pred-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const localRecord: PredictionRecord = {
    ...draft,
    id: docId,
    userId,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    _pendingSync: typeof navigator !== "undefined" && !navigator.onLine,
  };

  const currentCache = getCachedPredictions(userId);
  setCachedPredictions(userId, [localRecord, ...currentCache]);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "create_prediction",
      docId,
      payload: { ...draft, userId },
      createdAt: Date.now(),
    });
    return docId;
  }

  const path = `predictions/${docId}`;
  try {
    const cleanPayload = sanitizePredictionPayload(userId, draft);
    await setDoc(doc(db, "predictions", docId), {
      ...cleanPayload,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  } catch (error) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "create_prediction",
      docId,
      payload: { ...draft, userId },
      createdAt: Date.now(),
    });
    if (error instanceof Error && error.message.includes("Missing or insufficient permissions")) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
  return docId;
}

export async function updatePredictionOutcome(
  userId: string,
  docId: string,
  outcome: "pending" | "win" | "loss",
) {
  const updatedCache = getCachedPredictions(userId).map((r) =>
    r.id === docId
      ? {
          ...r,
          outcome,
          updated_at: new Date().toISOString(),
          _pendingSync: typeof navigator !== "undefined" && !navigator.onLine,
        }
      : r,
  );
  setCachedPredictions(userId, updatedCache);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "update_outcome",
      docId,
      outcome,
      createdAt: Date.now(),
    });
    return;
  }

  const path = `predictions/${docId}`;
  try {
    await updateDoc(doc(db, "predictions", docId), {
      outcome,
      updated_at: serverTimestamp(),
    });
  } catch (error) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "update_outcome",
      docId,
      outcome,
      createdAt: Date.now(),
    });
    if (error instanceof Error && error.message.includes("Missing or insufficient permissions")) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function deletePredictionRecord(userId: string, docId: string) {
  const remaining = getCachedPredictions(userId).filter((r) => r.id !== docId);
  setCachedPredictions(userId, remaining);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "delete_prediction",
      docId,
      createdAt: Date.now(),
    });
    return;
  }

  const path = `predictions/${docId}`;
  try {
    await deleteDoc(doc(db, "predictions", docId));
  } catch (error) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "delete_prediction",
      docId,
      createdAt: Date.now(),
    });
    if (error instanceof Error && error.message.includes("Missing or insufficient permissions")) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export async function fetchUserProfile(userId: string): Promise<UserProfileRecord | null> {
  const cached = getCachedProfile(userId);
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return cached;
  }
  const path = `users/${userId}`;
  try {
    const snap = await getDoc(doc(db, "users", userId));
    if (!snap.exists()) return cached;
    const d = snap.data();
    const profile: UserProfileRecord = {
      userId,
      display_name: String(d["display_name"] ?? ""),
    };
    if (typeof d["avatar_url"] === "string") profile.avatar_url = d["avatar_url"];
    if (typeof d["email"] === "string") profile.email = d["email"];
    setCachedProfile(userId, profile);
    return profile;
  } catch (error) {
    if (error instanceof Error && error.message.includes("Missing or insufficient permissions")) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return cached;
  }
}

export async function upsertUserProfile(
  userId: string,
  payload: { display_name: string; avatar_url?: string; email?: string },
) {
  const cleanName = payload.display_name.trim().slice(0, 80) || "Usuario";
  const profileRecord: UserProfileRecord = {
    userId,
    display_name: cleanName,
    ...(payload.avatar_url ? { avatar_url: payload.avatar_url.slice(0, 250000) } : {}),
    ...(payload.email ? { email: payload.email.slice(0, 200) } : {}),
    _pendingSync: typeof navigator !== "undefined" && !navigator.onLine,
  };
  setCachedProfile(userId, profileRecord);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "upsert_profile",
      payload: {
        display_name: cleanName,
        ...(payload.avatar_url ? { avatar_url: payload.avatar_url.slice(0, 250000) } : {}),
        ...(payload.email ? { email: payload.email.slice(0, 200) } : {}),
      },
      createdAt: Date.now(),
    });
    return;
  }

  const path = `users/${userId}`;
  try {
    const ref = doc(db, "users", userId);
    const existing = await getDoc(ref);
    const data: Record<string, unknown> = {
      userId,
      display_name: cleanName,
      updated_at: serverTimestamp(),
    };
    if (payload.avatar_url) data["avatar_url"] = payload.avatar_url.slice(0, 250000);
    if (payload.email) data["email"] = payload.email.slice(0, 200);

    if (existing.exists()) {
      await updateDoc(ref, data);
    } else {
      await setDoc(ref, {
        ...data,
        created_at: serverTimestamp(),
      });
    }
  } catch (error) {
    enqueueSyncOp(userId, {
      id: `op-${Date.now()}`,
      type: "upsert_profile",
      payload: {
        display_name: cleanName,
        ...(payload.avatar_url ? { avatar_url: payload.avatar_url.slice(0, 250000) } : {}),
        ...(payload.email ? { email: payload.email.slice(0, 200) } : {}),
      },
      createdAt: Date.now(),
    });
    if (error instanceof Error && error.message.includes("Missing or insufficient permissions")) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

export async function flushSyncQueue(userId: string): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;
  const queue = getSyncQueue(userId);
  if (queue.length === 0) return 0;

  const remaining: SyncOperation[] = [];
  let synced = 0;

  for (const op of queue) {
    try {
      if (op.type === "create_prediction") {
        const cleanPayload = sanitizePredictionPayload(userId, op.payload);
        await setDoc(doc(db, "predictions", op.docId), {
          ...cleanPayload,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
        synced++;
      } else if (op.type === "update_outcome") {
        await updateDoc(doc(db, "predictions", op.docId), {
          outcome: op.outcome,
          updated_at: serverTimestamp(),
        });
        synced++;
      } else if (op.type === "delete_prediction") {
        await deleteDoc(doc(db, "predictions", op.docId));
        synced++;
      } else if (op.type === "upsert_profile") {
        const ref = doc(db, "users", userId);
        const existing = await getDoc(ref);
        const data: Record<string, unknown> = {
          userId,
          display_name: op.payload.display_name.slice(0, 80),
          updated_at: serverTimestamp(),
        };
        if (op.payload.avatar_url) data["avatar_url"] = op.payload.avatar_url.slice(0, 250000);
        if (op.payload.email) data["email"] = op.payload.email.slice(0, 200);

        if (existing.exists()) {
          await updateDoc(ref, data);
        } else {
          await setDoc(ref, {
            ...data,
            created_at: serverTimestamp(),
          });
        }
        synced++;
      }
    } catch {
      remaining.push(op);
    }
  }

  saveSyncQueue(userId, remaining);
  return synced;
}

export async function compressAvatarToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const size = 160;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error("Canvas unavailable"));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        URL.revokeObjectURL(objectUrl);
        resolve(canvas.toDataURL("image/webp", 0.8));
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
