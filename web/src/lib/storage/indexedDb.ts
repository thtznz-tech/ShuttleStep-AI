"use client";

import {
  FEATURE_NAMES,
  type CoachReport,
  type LabeledSample,
  type StoredMLModelRecord,
  type TrainingSession,
} from "@/types/badminton";

const DB_NAME = "badminton-footwork-db";
const DB_VERSION = 1;
const STORE_SESSIONS = "sessions";
const STORE_LABELED = "labeledSamples";
const STORE_MODELS = "mlModels";

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error("目前環境不支援 IndexedDB"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_LABELED)) {
        db.createObjectStore(STORE_LABELED, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_MODELS)) {
        db.createObjectStore(STORE_MODELS, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("無法開啟 IndexedDB"));
  });
}

async function getAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
    db.close();
  });
}

async function writeStore(
  storeName: string,
  write: (store: IDBObjectStore) => void
): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("本機資料寫入中止"));
      write(tx.objectStore(storeName));
    });
  } finally {
    db.close();
  }
}

export async function listSessions(): Promise<TrainingSession[]> {
  const items = await getAll<TrainingSession>(STORE_SESSIONS);
  return items.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

export async function saveSession(session: TrainingSession): Promise<void> {
  await writeStore(STORE_SESSIONS, (store) => store.put(session));
}

export async function saveSessionReport(id: string, report: CoachReport): Promise<boolean> {
  let found = false;
  // Read and update in the same transaction. A late response must never recreate a deleted session.
  await writeStore(STORE_SESSIONS, (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const session: TrainingSession | undefined = request.result;
      if (session) {
        found = true;
        store.put({ ...session, coachReport: report });
      }
    };
  });
  return found;
}

export async function deleteSession(id: string): Promise<void> {
  await writeStore(STORE_SESSIONS, (store) => store.delete(id));
}

export async function listLabeledSamples(): Promise<LabeledSample[]> {
  const items = await getAll<LabeledSample>(STORE_LABELED);
  return items.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

export async function saveLabeledSample(sample: LabeledSample): Promise<void> {
  await writeStore(STORE_LABELED, (store) => store.put(sample));
}

export async function deleteLabeledSample(id: string): Promise<void> {
  await writeStore(STORE_LABELED, (store) => store.delete(id));
}

export async function clearLabeledSamples(): Promise<void> {
  await writeStore(STORE_LABELED, (store) => store.clear());
}

export async function listMLModels(): Promise<StoredMLModelRecord[]> {
  const items = await getAll<StoredMLModelRecord>(STORE_MODELS);
  return items.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
}

export async function saveMLModel(record: StoredMLModelRecord): Promise<void> {
  await writeStore(STORE_MODELS, (store) => store.put(record));
}

export async function deleteMLModel(id: string): Promise<void> {
  await writeStore(STORE_MODELS, (store) => store.delete(id));
}

export function exportSessionJson(session: TrainingSession): string {
  return JSON.stringify(session, null, 2);
}

export function exportSessionCsv(session: TrainingSession): string {
  const headers = [
    "index",
    "tMs",
    "footworkClass",
    "classifierSource",
    "confidence",
    "leadingFoot",
    "leftPeakG",
    "rightPeakG",
    "splitStepDeltaMs",
    "brakingPeakG",
    "heelStrikePitchDeg",
    "ankleRollPeakDeg",
    "airTimeMs",
    "contactMs",
    "stepIntervalMs",
    "midAirYawDeg",
    "flags",
    "timingQuality",
    "unclassifiedReason",
  ];
  const rows = session.events.map((e) =>
    [
      e.index,
      Math.round(e.tMs),
      e.footworkClass,
      e.bilateralAvailable === false ? null : e.classifierSource,
      e.bilateralAvailable === false ? null : e.confidence,
      e.splitStepDeltaMs == null ? null : e.leadingFoot,
      e.leftPeakG,
      e.rightPeakG,
      e.bilateralAvailable === false ? null : e.splitStepDeltaMs,
      e.brakingPeakG,
      e.heelStrikePitchDeg,
      e.ankleRollPeakDeg,
      e.bilateralAvailable === false ? null : e.airTimeMs,
      e.bilateralAvailable === false ? null : e.contactMs,
      e.stepIntervalMs,
      e.midAirYawDeg,
      `"${e.flags.join("|")}"`,
      e.timingQuality,
      e.unclassifiedReason,
    ].join(",")
  );
  return [headers.join(","), ...rows].join("\n");
}

export function exportLabeledDatasetJson(samples: LabeledSample[]): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      featureNames: [...FEATURE_NAMES],
      samples: samples.map((s) => ({
        id: s.id,
        label: s.label,
        features: s.features,
        featureVersion: s.featureVersion,
        recordedAt: s.recordedAt,
        source: s.source,
        participantId: s.participantId,
        sessionId: s.sessionId,
        tMs: s.tMs,
      })),
    },
    null,
    2
  );
}

export function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
