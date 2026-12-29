"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Brain,
  Cpu,
  History,
  Sparkles,
} from "lucide-react";
import {
  DRILL_LABELS,
  type CalibrationState,
  type ClassifierMode,
  type CoachReport,
  type DrillContext,
  type FootSensorDiagnostics,
  type FootworkEvent,
  type Handedness,
  type ImuSample,
  type LabeledSample,
  type LiveFootworkEvent,
  type ReceiverStatus,
  type TimingQuality,
  type StoredMLModelRecord,
  type TrainingSession,
} from "@/types/badminton";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  processFootSample,
} from "@/lib/biomechanics/orientation";
import { DualFootStreamAligner, parseSerialLine, receiverTimingQuality } from "@/lib/biomechanics/protocol";
import { computeSessionSummary } from "@/lib/biomechanics/sessionMetrics";
import {
  SIMULATION_SCENARIOS,
  generateScenarioRawSamples,
  generateSimulatedSession,
  type SimulationScenario,
} from "@/lib/biomechanics/simulator";
import { validateCustomModel } from "@/lib/biomechanics/mlClassifier";
import { FootworkAnalyzer } from "@/lib/biomechanics/stepDetector";
import {
  WebSerialClient,
  isWebSerialSupported,
} from "@/lib/serial/webSerialClient";
import {
  clearLabeledSamples,
  deleteLabeledSample,
  deleteMLModel,
  deleteSession,
  listLabeledSamples,
  listMLModels,
  listSessions,
  saveLabeledSample,
  saveMLModel,
  saveSession,
  saveSessionReport,
} from "@/lib/storage/indexedDb";
import { CoachReportView } from "@/components/CoachReportView";
import { HardwareGuideView } from "@/components/HardwareGuideView";
import { HistoryTrendsView } from "@/components/HistoryTrendsView";
import { LiveMonitorView } from "@/components/LiveMonitorView";
import {
  createTelemetryBuffer,
  pushTelemetrySample,
} from "@/components/LiveWaveformCanvas";
import { MlStudioView } from "@/components/MlStudioView";
import { TopControlBar, type ConnectionSource } from "@/components/TopControlBar";

type TabId = "live" | "report" | "ml" | "history" | "hardware";

interface Recording {
  startedAt: number;
  events: FootworkEvent[];
  drillContext: DrillContext;
  handedness: Handedness;
  classifierMode: ClassifierMode;
  modelId?: string;
  customModelName?: string;
}

const initialKpis = {
  steps: 0,
  lastDeltaTMs: null as number | null,
  maxPeakG: 0,
  maxRollDeg: 0,
};

function mergeSaved<T extends { id: string }>(current: T[], saved: T[]) {
  if (!current.length) return saved;
  const ids = new Set(current.map((record) => record.id));
  return [...current, ...saved.filter((record) => !ids.has(record.id))];
}

function newSessionId() {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const TABS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "live", label: "即時訓練監測", icon: Activity },
  { id: "report", label: "AI 教練報告", icon: Sparkles },
  { id: "ml", label: "標記與自訓 ML", icon: Brain },
  { id: "history", label: "歷史紀錄與趨勢", icon: History },
  { id: "hardware", label: "硬體接線指南", icon: Cpu },
];

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("live");
  const [connectionSource, setConnectionSource] = useState<ConnectionSource>("none");
  const [webSerialSupported, setWebSerialSupported] = useState(true);
  const [receiverStatus, setReceiverStatus] = useState<ReceiverStatus | null>(null);
  const statusRef = useRef<ReceiverStatus | null>(null);
  const [timingQuality, setTimingQuality] = useState<TimingQuality>("unknown");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  const [drillContext, setDrillContext] = useState<DrillContext>("front_net");
  const [handedness, setHandedness] = useState<Handedness>("right");
  const [classifierMode, setClassifierMode] = useState<ClassifierMode>("physics");
  const [ecoMode, setEcoMode] = useState(false);

  const [calibration, setCalibration] = useState<CalibrationState>(createDefaultCalibration);
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationProgressPct, setCalibrationProgressPct] = useState(0);
  const [singleFootWarning, setSingleFootWarning] = useState<
    "none" | "left_missing" | "right_missing" | "both_missing"
  >("none");

  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [liveEvents, setLiveEvents] = useState<LiveFootworkEvent[]>([]);
  const [participantId, setParticipantId] = useState("");
  const captureRef = useRef<Pick<LiveFootworkEvent, "source" | "sessionId"> | null>(null);
  const [liveKpis, setLiveKpis] = useState(initialKpis);
  const [sensorDiagnostics, setSensorDiagnostics] = useState<{
    left: FootSensorDiagnostics | null;
    right: FootSensorDiagnostics | null;
  }>({ left: null, right: null });

  const [sessions, setSessions] = useState<TrainingSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [labeledSamples, setLabeledSamples] = useState<LabeledSample[]>([]);
  const [mlModels, setMlModels] = useState<StoredMLModelRecord[]>([]);
  const [activeModelId, setActiveModelId] = useState<string | null>(null);
  const activeModel =
    mlModels.find((m) => m.id === activeModelId) ?? (isRecording ? null : mlModels[0] ?? null);

  // Real-time high-frequency refs (zero React re-renders per 100Hz IMU packet)
  const bufferRef = useRef(createTelemetryBuffer(240));
  const serialClientRef = useRef<WebSerialClient | null>(null);
  const alignerRef = useRef(new DualFootStreamAligner());
  const lastArrival = useRef({ left: -Infinity, right: -Infinity });
  const leftAhrsRef = useRef(new MadgwickAHRS(0.12));
  const rightAhrsRef = useRef(new MadgwickAHRS(0.12));
  const analyzerRef = useRef(new FootworkAnalyzer("right"));
  const calibrationRef = useRef<CalibrationState>(createDefaultCalibration());
  const simTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const latestDiagRef = useRef<{
    left: FootSensorDiagnostics | null;
    right: FootSensorDiagnostics | null;
  }>({ left: null, right: null });

  const calibrationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isCalibratingRef = useRef(false);
  const hasManualCalRef = useRef(false);
  const autoTaredLeftRef = useRef(false);
  const autoTaredRightRef = useRef(false);
  const autoTareLeftBufRef = useRef<ImuSample[]>([]);
  const autoTareRightBufRef = useRef<ImuSample[]>([]);
  const calLeftBufRef = useRef<ImuSample[]>([]);
  const calRightBufRef = useRef<ImuSample[]>([]);
  const recordingRef = useRef<Recording | null>(null);

  // Load persisted IndexedDB data on mount
  useEffect(() => {
    let cancelled = false;
    setWebSerialSupported(isWebSerialSupported());
    void (async () => {
      try {
        const [savedSessions, savedSamples, savedModels] = await Promise.all([
          listSessions(),
          listLabeledSamples(),
          listMLModels(),
        ]);
        if (cancelled) return;
        setSessions((current) => mergeSaved(current, savedSessions));
        setActiveSessionId((id) => id ?? savedSessions[0]?.id ?? null);
        setLabeledSamples((current) => mergeSaved(current, savedSamples));
        const validModels = savedModels.filter((record) => validateCustomModel(record.model).ok);
        if (validModels.length < savedModels.length) {
          setErrorMessage("已略過驗證失敗的舊模型，請重新訓練後匯入。");
        }
        setMlModels((current) => mergeSaved(current, validModels));
        if (!recordingRef.current) setActiveModelId((id) => id ?? validModels[0]?.id ?? null);
      } catch {
        if (!cancelled) setStorageError("無法讀取本機資料庫，請檢查瀏覽器的儲存權限。");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync handedness & classifier settings into analyzer
  useEffect(() => {
    if (recordingRef.current) return;
    analyzerRef.current.setHandedness(handedness);
    analyzerRef.current.setCustomModel(activeModel?.model ?? null);
    analyzerRef.current.setMode(classifierMode);
  }, [classifierMode, activeModel, handedness, isRecording]);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecording) return;
    const t = setInterval(() => {
      const recording = recordingRef.current;
      if (recording) setRecordElapsedSec((Date.now() - recording.startedAt) / 1000);
    }, 200);
    return () => clearInterval(t);
  }, [isRecording]);

  // Throttled ~6Hz flush of live raw G / ZUPT / range diagnostics (keeps 100Hz loop free of React re-renders)
  useEffect(() => {
    if (connectionSource === "none") {
      setSensorDiagnostics({ left: null, right: null });
      return;
    }
    const t = setInterval(() => {
      if (connectionSource === "usb") {
        // Sensor clocks can both stop while the USB connection stays open.
        const now = performance.now();
        setTimingQuality(receiverTimingQuality(statusRef.current, now));
        const left = now - lastArrival.current.left <= 1500;
        const right = now - lastArrival.current.right <= 1500;
        setSingleFootWarning(left
          ? (right ? "none" : "right_missing")
          : (right ? "left_missing" : "both_missing"));
      }
      setSensorDiagnostics({
        left: latestDiagRef.current.left,
        right: latestDiagRef.current.right,
      });
    }, 180);
    return () => clearInterval(t);
  }, [connectionSource]);

  const handleEvent = useCallback((evt: FootworkEvent) => {
    recordingRef.current?.events.push(evt);
    const capture = captureRef.current;
    if (capture) {
      const liveEvent = { ...evt, ...capture };
      setLiveEvents((prev) => [...prev.slice(-49), liveEvent]);
    }
    setLiveKpis((prev) => ({
      steps: prev.steps + 1,
      lastDeltaTMs: evt.bilateralAvailable === false ? null : evt.splitStepDeltaMs,
      maxPeakG: Math.max(prev.maxPeakG, evt.brakingPeakG),
      maxRollDeg: Math.max(prev.maxRollDeg, evt.ankleRollPeakDeg),
    }));
  }, []);

  const handleIncomingSample = useCallback((raw: ImuSample) => {
    if (isCalibratingRef.current) {
      if (raw.foot === "left") calLeftBufRef.current.push(raw);
      else calRightBufRef.current.push(raw);
    }

    const ahrs = raw.foot === "left" ? leftAhrsRef.current : rightAhrsRef.current;
    let calSample = processFootSample(raw, calibrationRef.current, ahrs, 0.01);

    // Automatic initial quiet-stance tare: once a newly connected USB shoe sits still for 0.45s (45 stationary samples),
    // automatically zero out its natural shoe-lace slope & lateral camber so 3D shoes start level without false tilt!
    if (
      !hasManualCalRef.current &&
      !isCalibratingRef.current &&
      calSample.isStationary &&
      !raw.busFault &&
      !raw.scaleBlanking
    ) {
      if (raw.foot === "left" && !autoTaredLeftRef.current) {
        autoTareLeftBufRef.current.push(raw);
        if (autoTareLeftBufRef.current.length >= 45) {
          autoTaredLeftRef.current = true;
          const nextCal = calibrateNeutralStance(
            autoTareLeftBufRef.current,
            [],
            calibrationRef.current
          );
          calibrationRef.current = nextCal;
          setCalibration(nextCal);
          leftAhrsRef.current.zeroYawReference();
          calSample = processFootSample(raw, nextCal, ahrs, 0.01);
        }
      } else if (raw.foot === "right" && !autoTaredRightRef.current) {
        autoTareRightBufRef.current.push(raw);
        if (autoTareRightBufRef.current.length >= 45) {
          autoTaredRightRef.current = true;
          const nextCal = calibrateNeutralStance(
            [],
            autoTareRightBufRef.current,
            calibrationRef.current
          );
          calibrationRef.current = nextCal;
          setCalibration(nextCal);
          rightAhrsRef.current.zeroYawReference();
          calSample = processFootSample(raw, nextCal, ahrs, 0.01);
        }
      }
    }

    pushTelemetrySample(bufferRef.current, calSample);

    const cond = alignerRef.current.getConditioner(raw.foot);
    const condDiag = cond.getDiagnostics(
      calSample.pitchDeg,
      calSample.rollDeg,
      Boolean(calSample.isStationary),
      calSample
    );
    // In simulator mode (where pushBatch is bypassed), populate from calSample directly
    const diag: FootSensorDiagnostics =
      condDiag.updatedAtMs > 0
        ? condDiag
        : {
            foot: raw.foot,
            rawAccMagG: Math.round(calSample.accMagG * 100) / 100,
            normAccMagG: Math.round(calSample.accMagG * 100) / 100,
            axG: Math.round(calSample.axG * 100) / 100,
            ayG: Math.round(calSample.ayG * 100) / 100,
            azG: Math.round(calSample.azG * 100) / 100,
            gyroMagDps: Math.round(calSample.gyroMagDps * 10) / 10,
            pitchDeg: Math.round(calSample.pitchDeg * 10) / 10,
            rollDeg: Math.round(calSample.rollDeg * 10) / 10,
            isStationary: Boolean(calSample.isStationary),
            scaleDivisor: 1,
            rangeStatus: "16g_ok",
            updatedAtMs: calSample.tMs,
          };
    if (raw.foot === "left") latestDiagRef.current.left = diag;
    else latestDiagRef.current.right = diag;

    if (captureRef.current?.source === "usb") {
      analyzerRef.current.setTimingQuality(receiverTimingQuality(statusRef.current, performance.now()));
    }
    const evt = analyzerRef.current.pushSample(calSample);
    if (evt) handleEvent(evt);
  }, [handleEvent]);

  const persistNewSession = useCallback(async (session: TrainingSession) => {
    setSessions((prev) => [session, ...prev]);
    setActiveSessionId(session.id);
    try {
      await saveSession(session);
    } catch {
      setStorageError("場次只保留在目前分頁，請在重新整理前匯出 JSON。");
    }
  }, []);

  const finishRecording = useCallback(() => {
    const capture = captureRef.current;
    const recording = recordingRef.current;
    if (!capture || !recording) return;
    for (const raw of alignerRef.current.flush()) handleIncomingSample(raw);
    const flushed = analyzerRef.current.flush();
    if (flushed) handleEvent(flushed);
    recordingRef.current = null;
    setIsRecording(false);
    analyzerRef.current.reset();
    captureRef.current = { ...capture, sessionId: newSessionId() };

    const { events, startedAt, drillContext, handedness, classifierMode, customModelName } = recording;
    const durationSec = Math.max(1, (Date.now() - startedAt) / 1000);
    const summary = computeSessionSummary(events, durationSec, drillContext, handedness, classifierMode);
    void persistNewSession({
      id: capture.sessionId,
      title: `${DRILL_LABELS[drillContext].zh} ${new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}`,
      recordedAt: new Date().toISOString(),
      source: capture.source,
      drillContext,
      handedness,
      classifierMode,
      customModelName,
      durationSec,
      events,
      summary,
    });
    setActiveTab("report");
  }, [handleEvent, handleIncomingSample, persistNewSession]);

  const stopSimulator = useCallback(() => {
    if (simTimerRef.current) {
      clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
  }, []);

  const handleDisconnect = useCallback(() => {
    stopSimulator();
    const client = serialClientRef.current;
    serialClientRef.current = null;
    finishRecording();
    captureRef.current = null;
    if (calibrationTimerRef.current) clearInterval(calibrationTimerRef.current);
    isCalibratingRef.current = false;
    setIsCalibrating(false);
    setConnectionSource("none");
    setSingleFootWarning("none");
    statusRef.current = null;
    setTimingQuality("unknown");
    setReceiverStatus(null);
    void client?.disconnect();
  }, [finishRecording, stopSimulator]);

  useEffect(() => {
    return () => {
      stopSimulator();
      if (calibrationTimerRef.current) clearInterval(calibrationTimerRef.current);
      const client = serialClientRef.current;
      serialClientRef.current = null;
      void client?.disconnect();
    };
  }, [stopSimulator]);

  const handleConnectUsb = async () => {
    if (serialClientRef.current || captureRef.current) return;
    setErrorMessage(null);
    stopSimulator();
    lastArrival.current = { left: -Infinity, right: -Infinity };
    const client = new WebSerialClient();
    serialClientRef.current = client;
    calibrationRef.current = createDefaultCalibration();
    setCalibration(calibrationRef.current);
    captureRef.current = { source: "usb", sessionId: newSessionId() };
    alignerRef.current.reset();
    leftAhrsRef.current.reset();
    rightAhrsRef.current.reset();
    analyzerRef.current.reset();
    hasManualCalRef.current = false;
    autoTaredLeftRef.current = false;
    autoTaredRightRef.current = false;
    autoTareLeftBufRef.current = [];
    autoTareRightBufRef.current = [];
    latestDiagRef.current = { left: null, right: null };
    setLiveEvents([]);
    setLiveKpis(initialKpis);
    bufferRef.current = createTelemetryBuffer(240);

    try {
      await client.connect({
        onLine: (line) => {
          if (serialClientRef.current !== client) return;
          const parsed = parseSerialLine(line);
          if (parsed.kind === "batch") {
            const ordered = alignerRef.current.pushBatch(parsed);
            lastArrival.current[parsed.foot] = performance.now();
            for (const s of ordered) handleIncomingSample(s);
          } else if (parsed.kind === "status") {
            const now = performance.now();
            const status = { ...parsed, lastUpdatedAt: now };
            statusRef.current = status;
            setReceiverStatus(status);
            analyzerRef.current.setTimingQuality(receiverTimingQuality(status, now));
          }
        },
        onError: (msg) => {
          if (serialClientRef.current === client) setErrorMessage(`USB 連線警告：${msg}`);
        },
        onDisconnect: () => {
          if (serialClientRef.current === client) handleDisconnect();
        },
      });
      if (serialClientRef.current !== client) {
        await client.disconnect();
        return;
      }
      setConnectionSource("usb");
    } catch (err) {
      if (serialClientRef.current !== client) return;
      handleDisconnect();
      const msg = err instanceof Error ? err.message : "無法連接 USB 接收器";
      setErrorMessage(msg);
    }
  };

  const handleStartSimulator = (scenario: SimulationScenario) => {
    if (serialClientRef.current || captureRef.current) return;
    setErrorMessage(null);
    stopSimulator();

    captureRef.current = { source: "simulator", sessionId: newSessionId() };
    const { leftRaw, rightRaw } = generateScenarioRawSamples(scenario, handedness);
    const cal = calibrateNeutralStance(
      leftRaw.slice(0, 50),
      rightRaw.slice(0, 50),
      createDefaultCalibration()
    );
    calibrationRef.current = cal;
    setCalibration(cal);
    hasManualCalRef.current = true;
    alignerRef.current.reset();
    leftAhrsRef.current.reset();
    rightAhrsRef.current.reset();
    analyzerRef.current.reset();
    latestDiagRef.current = { left: null, right: null };
    setLiveEvents([]);
    setLiveKpis(initialKpis);
    bufferRef.current = createTelemetryBuffer(240);
    setConnectionSource("simulator");
    setSingleFootWarning("none");

    let idx = 0;
    let timeOffsetMs = 0;

    // 50Hz timer advancing 2 samples/tick = realistic 100Hz continuous dual-foot loop
    simTimerRef.current = setInterval(() => {
      for (let k = 0; k < 2; k++) {
        if (idx >= leftRaw.length) {
          idx = 0;
          timeOffsetMs += leftRaw[leftRaw.length - 1].tMs + 100;
        }
        const lSample = { ...leftRaw[idx], tMs: leftRaw[idx].tMs + timeOffsetMs };
        const rSample = { ...rightRaw[idx], tMs: rightRaw[idx].tMs + timeOffsetMs };
        handleIncomingSample(lSample);
        handleIncomingSample(rSample);
        idx++;
      }
    }, 20);
  };

  const handleStartCalibration = () => {
    if (connectionSource === "none" || recordingRef.current || isCalibratingRef.current) return;
    isCalibratingRef.current = true;
    calLeftBufRef.current = [];
    calRightBufRef.current = [];
    setIsCalibrating(true);
    setCalibrationProgressPct(0);

    if (connectionSource === "usb" && serialClientRef.current) {
      void serialClientRef.current.sendCommand("CAL").catch(() => {});
    }

    const started = Date.now();
    calibrationTimerRef.current = setInterval(() => {
      const pct = Math.min(100, ((Date.now() - started) / 2000) * 100);
      setCalibrationProgressPct(pct);
      if (pct >= 100) {
        if (calibrationTimerRef.current) clearInterval(calibrationTimerRef.current);
        isCalibratingRef.current = false;
        const nextCal = calibrateNeutralStance(
          calLeftBufRef.current,
          calRightBufRef.current,
          calibrationRef.current
        );
        calibrationRef.current = nextCal;
        setCalibration(nextCal);
        hasManualCalRef.current = true;
        // Reset Yaw reference ("固定姿勢重置 Reset Reference") and clear stale pre-calibration peak noise
        leftAhrsRef.current.zeroYawReference();
        rightAhrsRef.current.zeroYawReference();
        if (!recordingRef.current) {
          setLiveKpis((prev) => ({
            ...prev,
            maxPeakG: 0,
            maxRollDeg: 0,
          }));
        }
        setIsCalibrating(false);
      }
    }, 100);
  };

  const handleToggleRecord = () => {
    if (recordingRef.current) {
      finishRecording();
      return;
    }
    const capture = captureRef.current;
    if (!capture || isCalibratingRef.current) return;
    // Finish processing pre-recording samples before resetting the detector's event window.
    for (const raw of alignerRef.current.flush()) handleIncomingSample(raw);
    const analyzer = analyzerRef.current;
    analyzer.reset();
    analyzer.setHandedness(handedness);
    analyzer.setCustomModel(activeModel?.model ?? null);
    analyzer.setMode(classifierMode);
    const mode = analyzer.getMode();
    setActiveModelId(activeModel?.id ?? null);
    captureRef.current = { ...capture, sessionId: newSessionId() };
    recordingRef.current = {
      startedAt: Date.now(),
      events: [],
      drillContext,
      handedness,
      classifierMode: mode,
      modelId: activeModel?.id,
      customModelName: mode === "custom_ml" ? activeModel?.name : undefined,
    };
    setLiveEvents([]);
    setLiveKpis(initialKpis);
    setRecordElapsedSec(0);
    setIsRecording(true);
  };

  const handleQuickGenerateSession = async (scenario: SimulationScenario) => {
    const sim = generateSimulatedSession(
      scenario, handedness, undefined, classifierMode, activeModel?.model
    );
    const drill = SIMULATION_SCENARIOS[scenario].drill;
    const summary = computeSessionSummary(
      sim.events,
      sim.durationSec,
      drill,
      handedness,
      sim.classifierMode
    );

    const session: TrainingSession = {
      id: newSessionId(),
      title: `模擬：${SIMULATION_SCENARIOS[scenario].zh}`,
      recordedAt: new Date().toISOString(),
      source: "simulator",
      drillContext: drill,
      handedness,
      classifierMode: sim.classifierMode,
      customModelName: sim.classifierMode === "custom_ml" ? activeModel?.name : undefined,
      durationSec: sim.durationSec,
      events: sim.events,
      summary,
    };

    await persistNewSession(session);
    setActiveTab("report");
  };

  const handleToggleClassifier = () => {
    if (recordingRef.current) return;
    if (classifierMode === "physics") {
      if (mlModels.length === 0) {
        setErrorMessage(
          "尚未匯入任何自訓 ML 模型，已先為您切換至「標記與自訓 ML」頁面。"
        );
        setActiveTab("ml");
        return;
      }
      setClassifierMode("custom_ml");
    } else {
      setClassifierMode("physics");
    }
  };

  const handleUpdateSessionReport = async (sessionId: string, report: CoachReport) => {
    let saved = false;
    try {
      saved = await saveSessionReport(sessionId, report);
    } catch {
      setStorageError("教練報告未能寫入本機，請在重新整理前匯出 JSON。");
    }
    setSessions((prev) => prev.map((s) =>
      s.id === sessionId ? { ...s, coachReport: report } : s
    ));
    return saved;
  };

  const handleDeleteSession = async (id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
    setActiveSessionId((current) => current === id ? null : current);
    try {
      await deleteSession(id);
    } catch {
      setStorageError("本機場次刪除失敗，重新整理後可能再次顯示。");
    }
  };

  const handleAddLabeledSamples = async (samples: LabeledSample[]) => {
    setLabeledSamples((prev) => [...samples, ...prev]);
    for (const s of samples) {
      try {
        await saveLabeledSample(s);
      } catch {
        setStorageError("標記樣本未能完整寫入本機，請在重新整理前匯出訓練集。");
      }
    }
  };

  const handleDeleteLabeledSample = async (id: string) => {
    setLabeledSamples((prev) => prev.filter((s) => s.id !== id));
    try {
      await deleteLabeledSample(id);
    } catch {
      setStorageError("本機樣本刪除失敗，重新整理後可能再次顯示。");
    }
  };

  const handleClearLabeledSamples = async () => {
    setLabeledSamples([]);
    try {
      await clearLabeledSamples();
    } catch {
      setStorageError("本機樣本清空失敗，重新整理後可能再次顯示。");
    }
  };

  const handleImportModel = async (record: StoredMLModelRecord) => {
    setMlModels((prev) => [record, ...prev]);
    if (!recordingRef.current) setActiveModelId(record.id);
    try {
      await saveMLModel(record);
    } catch {
      setStorageError("模型只保留在目前分頁，重新整理後需要再次匯入。");
    }
  };

  const handleDeleteModel = async (id: string) => {
    if (recordingRef.current?.modelId === id) return;
    setMlModels((prev) => prev.filter((m) => m.id !== id));
    if (activeModel?.id === id) {
      const next = mlModels.find((m) => m.id !== id);
      setActiveModelId(next?.id ?? null);
      if (!next) setClassifierMode("physics");
    }
    try {
      await deleteMLModel(id);
    } catch {
      setStorageError("本機模型刪除失敗，重新整理後可能再次顯示。");
    }
  };

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
  const latestEvent =
    liveEvents.length > 0 ? liveEvents[liveEvents.length - 1] : null;

  return (
    <div className="min-h-screen bg-[#0B1117] text-slate-100">
      <TopControlBar
        connectionSource={connectionSource}
        receiverStatus={receiverStatus}
        classifierMode={classifierMode}
        activeModel={activeModel}
        isRecording={isRecording}
        ecoMode={ecoMode}
        onToggleClassifier={handleToggleClassifier}
        onToggleEcoMode={() => setEcoMode((v) => !v)}
      />

      {/* Single-Row Accessible Tab Bar */}
      <nav
        role="tablist"
        aria-label="主功能分頁"
        className="border-b border-slate-800/80 bg-[#0D151F]/90"
      >
        <div className="mx-auto flex max-w-7xl overflow-x-auto px-4 sm:px-6">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`app-tab inline-flex items-center gap-2 px-4 py-3 text-sm font-medium transition ${
                  selected ? "text-emerald-300" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {storageError && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            {storageError}
          </div>
        )}
        <div role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
          {activeTab === "live" && (
            <LiveMonitorView
              connectionSource={connectionSource}
              webSerialSupported={webSerialSupported}
              drillContext={drillContext}
              handedness={handedness}
              classifierMode={classifierMode}
              ecoMode={ecoMode}
              isRecording={isRecording}
              recordElapsedSec={recordElapsedSec}
              isCalibrating={isCalibrating}
              calibrationProgressPct={calibrationProgressPct}
              calibration={calibration}
              singleFootWarning={singleFootWarning}
              timingQuality={timingQuality}
              liveEvents={liveEvents}
              liveKpis={liveKpis}
              sensorDiagnostics={sensorDiagnostics}
              bufferRef={bufferRef}
              errorMessage={errorMessage}
              onChangeDrill={setDrillContext}
              onChangeHandedness={setHandedness}
              onConnectUsb={handleConnectUsb}
              onDisconnect={handleDisconnect}
              onStartSimulator={handleStartSimulator}
              onQuickGenerateSession={handleQuickGenerateSession}
              onStartCalibration={handleStartCalibration}
              onToggleRecord={handleToggleRecord}
            />
          )}

          {activeTab === "report" && (
            <CoachReportView
              key={activeSession?.id}
              sessions={sessions}
              activeSession={activeSession}
              onSelectSession={setActiveSessionId}
              onUpdateSessionReport={handleUpdateSessionReport}
            />
          )}

          {activeTab === "ml" && (
            <MlStudioView
              labeledSamples={labeledSamples}
              mlModels={mlModels}
              activeModelId={activeModel?.id ?? null}
              isRecording={isRecording}
              classifierMode={classifierMode}
              latestEvent={latestEvent}
              participantId={participantId}
              onParticipantIdChange={setParticipantId}
              onAddLabeledSamples={handleAddLabeledSamples}
              onDeleteLabeledSample={handleDeleteLabeledSample}
              onClearLabeledSamples={handleClearLabeledSamples}
              onImportModel={handleImportModel}
              onActivateModel={(id) => { if (!recordingRef.current) setActiveModelId(id); }}
              onDeleteModel={handleDeleteModel}
              onSetClassifierMode={(mode) => { if (!recordingRef.current) setClassifierMode(mode); }}
            />
          )}

          {activeTab === "history" && (
            <HistoryTrendsView
              sessions={sessions}
              onOpenSession={(id) => {
                setActiveSessionId(id);
                setActiveTab("report");
              }}
              onDeleteSession={handleDeleteSession}
            />
          )}

          {activeTab === "hardware" && <HardwareGuideView />}
        </div>
      </main>
    </div>
  );
}
