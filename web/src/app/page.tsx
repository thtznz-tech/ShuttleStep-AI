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
  type ReceiverStatus,
  type StoredMLModelRecord,
  type TrainingSession,
} from "@/types/badminton";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  processFootSample,
} from "@/lib/biomechanics/orientation";
import { DualFootStreamAligner, parseSerialLine } from "@/lib/biomechanics/protocol";
import { computeSessionSummary } from "@/lib/biomechanics/sessionMetrics";
import {
  SIMULATION_SCENARIOS,
  generateScenarioRawSamples,
  generateSimulatedSession,
  type SimulationScenario,
} from "@/lib/biomechanics/simulator";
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
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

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
  const [liveEvents, setLiveEvents] = useState<FootworkEvent[]>([]);
  const [liveKpis, setLiveKpis] = useState({
    steps: 0,
    lastDeltaTMs: 0,
    maxPeakG: 0,
    maxRollDeg: 0,
  });
  const [sensorDiagnostics, setSensorDiagnostics] = useState<{
    left: FootSensorDiagnostics | null;
    right: FootSensorDiagnostics | null;
  }>({ left: null, right: null });

  const [sessions, setSessions] = useState<TrainingSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [labeledSamples, setLabeledSamples] = useState<LabeledSample[]>([]);
  const [mlModels, setMlModels] = useState<StoredMLModelRecord[]>([]);
  const [activeModelId, setActiveModelId] = useState<string | null>(null);

  // Real-time high-frequency refs (zero React re-renders per 100Hz IMU packet)
  const bufferRef = useRef(createTelemetryBuffer(240));
  const serialClientRef = useRef<WebSerialClient | null>(null);
  const alignerRef = useRef(new DualFootStreamAligner());
  const leftAhrsRef = useRef(new MadgwickAHRS(0.12));
  const rightAhrsRef = useRef(new MadgwickAHRS(0.12));
  const analyzerRef = useRef(new FootworkAnalyzer("right"));
  const calibrationRef = useRef<CalibrationState>(createDefaultCalibration());
  const simTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const latestDiagRef = useRef<{
    left: FootSensorDiagnostics | null;
    right: FootSensorDiagnostics | null;
  }>({ left: null, right: null });

  const isCalibratingRef = useRef(false);
  const hasManualCalRef = useRef(false);
  const autoTaredLeftRef = useRef(false);
  const autoTaredRightRef = useRef(false);
  const autoTareLeftBufRef = useRef<ImuSample[]>([]);
  const autoTareRightBufRef = useRef<ImuSample[]>([]);
  const calLeftBufRef = useRef<ImuSample[]>([]);
  const calRightBufRef = useRef<ImuSample[]>([]);
  const isRecordingRef = useRef(false);
  const recordedEventsRef = useRef<FootworkEvent[]>([]);
  const recordStartedAtRef = useRef<number>(0);

  // Load persisted IndexedDB data on mount
  useEffect(() => {
    setWebSerialSupported(isWebSerialSupported());
    void (async () => {
      try {
        const [savedSessions, savedSamples, savedModels] = await Promise.all([
          listSessions(),
          listLabeledSamples(),
          listMLModels(),
        ]);
        setSessions(savedSessions);
        if (savedSessions[0]) setActiveSessionId(savedSessions[0].id);
        setLabeledSamples(savedSamples);
        setMlModels(savedModels);
        if (savedModels[0]) {
          setActiveModelId(savedModels[0].id);
          analyzerRef.current.setCustomModel(savedModels[0].model);
        }
      } catch {
        // Ignore IndexedDB unavailability in restricted environments
      }
    })();
  }, []);

  // Sync handedness & classifier settings into analyzer
  useEffect(() => {
    analyzerRef.current.setHandedness(handedness);
  }, [handedness]);

  useEffect(() => {
    const modelRecord =
      mlModels.find((m) => m.id === activeModelId) ?? mlModels[0] ?? null;
    analyzerRef.current.setCustomModel(modelRecord?.model ?? null);
    analyzerRef.current.setMode(classifierMode);
  }, [classifierMode, mlModels, activeModelId]);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecording) return;
    const t = setInterval(() => {
      setRecordElapsedSec((Date.now() - recordStartedAtRef.current) / 1000);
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
      setSensorDiagnostics({
        left: latestDiagRef.current.left,
        right: latestDiagRef.current.right,
      });
    }, 180);
    return () => clearInterval(t);
  }, [connectionSource]);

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

    const evt = analyzerRef.current.pushSample(calSample);
    if (evt) {
      if (isRecordingRef.current) {
        recordedEventsRef.current.push(evt);
      }
      setLiveEvents((prev) => [...prev.slice(-49), evt]);
      setLiveKpis((prev) => ({
        steps: prev.steps + 1,
        lastDeltaTMs: evt.splitStepDeltaMs,
        maxPeakG: Math.max(prev.maxPeakG, evt.brakingPeakG),
        maxRollDeg: Math.max(prev.maxRollDeg, evt.ankleRollPeakDeg),
      }));
    }
  }, []);

  const stopSimulator = useCallback(() => {
    if (simTimerRef.current) {
      clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
  }, []);

  const handleDisconnect = useCallback(async () => {
    stopSimulator();
    if (serialClientRef.current) {
      await serialClientRef.current.disconnect();
      serialClientRef.current = null;
    }
    isRecordingRef.current = false;
    setIsRecording(false);
    setConnectionSource("none");
    setSingleFootWarning("none");
  }, [stopSimulator]);

  useEffect(() => {
    return () => {
      stopSimulator();
      void serialClientRef.current?.disconnect();
    };
  }, [stopSimulator]);

  const handleConnectUsb = async () => {
    setErrorMessage(null);
    stopSimulator();
    const client = new WebSerialClient();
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
    setLiveKpis({ steps: 0, lastDeltaTMs: 0, maxPeakG: 0, maxRollDeg: 0 });

    try {
      await client.connect({
        onLine: (line) => {
          const parsed = parseSerialLine(line);
          if (parsed.kind === "batch") {
            const ordered = alignerRef.current.pushBatch(parsed);
            for (const s of ordered) handleIncomingSample(s);
            const lastT = ordered[ordered.length - 1]?.tMs ?? 0;
            const health = alignerRef.current.getHealth(lastT);
            setSingleFootWarning(health.singleFootWarning);
          } else if (parsed.kind === "status") {
            setReceiverStatus({
              uptimeMs: parsed.uptimeMs,
              leftHz: parsed.leftHz,
              rightHz: parsed.rightHz,
              leftLoss: parsed.leftLoss,
              rightLoss: parsed.rightLoss,
              rxMac: parsed.rxMac,
              lastUpdatedAt: Date.now(),
            });
          }
        },
        onError: (msg) => setErrorMessage(`USB 連線警告：${msg}`),
        onDisconnect: () => {
          setConnectionSource("none");
          setSingleFootWarning("none");
        },
      });
      serialClientRef.current = client;
      setConnectionSource("usb");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "無法連接 USB 接收器";
      setErrorMessage(msg);
      setConnectionSource("none");
    }
  };

  const handleStartSimulator = (scenario: SimulationScenario) => {
    setErrorMessage(null);
    void serialClientRef.current?.disconnect();
    stopSimulator();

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
    setLiveKpis({ steps: 0, lastDeltaTMs: 0, maxPeakG: 0, maxRollDeg: 0 });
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
    if (connectionSource === "none") return;
    isCalibratingRef.current = true;
    calLeftBufRef.current = [];
    calRightBufRef.current = [];
    setIsCalibrating(true);
    setCalibrationProgressPct(0);

    if (connectionSource === "usb" && serialClientRef.current) {
      void serialClientRef.current.sendCommand("CAL").catch(() => {});
    }

    const started = Date.now();
    const timer = setInterval(() => {
      const pct = Math.min(100, ((Date.now() - started) / 2000) * 100);
      setCalibrationProgressPct(pct);
      if (pct >= 100) {
        clearInterval(timer);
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
        if (!isRecordingRef.current) {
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

  const persistNewSession = async (session: TrainingSession) => {
    setSessions((prev) => [session, ...prev]);
    setActiveSessionId(session.id);
    try {
      await saveSession(session);
    } catch {
      // fallback in-memory if IndexedDB blocked
    }
  };

  const handleToggleRecord = async () => {
    if (!isRecording) {
      recordedEventsRef.current = [];
      recordStartedAtRef.current = Date.now();
      setRecordElapsedSec(0);
      isRecordingRef.current = true;
      setIsRecording(true);
      return;
    }

    isRecordingRef.current = false;
    setIsRecording(false);
    const flushed = analyzerRef.current.flush();
    if (flushed) recordedEventsRef.current.push(flushed);

    const events = [...recordedEventsRef.current];
    const durationSec = Math.max(1, (Date.now() - recordStartedAtRef.current) / 1000);
    const activeModel =
      mlModels.find((m) => m.id === activeModelId) ?? mlModels[0] ?? null;
    const summary = computeSessionSummary(
      events,
      durationSec,
      drillContext,
      handedness,
      classifierMode
    );

    const session: TrainingSession = {
      id: `sess_${Date.now()}`,
      title: `${DRILL_LABELS[drillContext].zh} ${new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}`,
      recordedAt: new Date().toISOString(),
      source: connectionSource === "usb" ? "usb" : "simulator",
      drillContext,
      handedness,
      classifierMode,
      customModelName: classifierMode === "custom_ml" ? activeModel?.name : undefined,
      durationSec,
      events,
      summary,
    };

    await persistNewSession(session);
    setActiveTab("report");
  };

  const handleQuickGenerateSession = async (scenario: SimulationScenario) => {
    const sim = generateSimulatedSession(scenario, handedness);
    const drill = SIMULATION_SCENARIOS[scenario].drill;
    const summary = computeSessionSummary(
      sim.events,
      sim.durationSec,
      drill,
      handedness,
      classifierMode
    );
    const activeModel =
      mlModels.find((m) => m.id === activeModelId) ?? mlModels[0] ?? null;

    const session: TrainingSession = {
      id: `sess_${Date.now()}`,
      title: `模擬：${SIMULATION_SCENARIOS[scenario].zh}`,
      recordedAt: new Date().toISOString(),
      source: "simulator",
      drillContext: drill,
      handedness,
      classifierMode,
      customModelName: classifierMode === "custom_ml" ? activeModel?.name : undefined,
      durationSec: sim.durationSec,
      events: sim.events,
      summary,
    };

    await persistNewSession(session);
    setActiveTab("report");
  };

  const handleToggleClassifier = () => {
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
    let updated: TrainingSession | null = null;
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        updated = { ...s, coachReport: report };
        return updated;
      })
    );
    if (updated) {
      try {
        await saveSession(updated);
      } catch {
        // ignore
      }
    }
  };

  const handleDeleteSession = async (id: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id ?? null);
      }
      return next;
    });
    try {
      await deleteSession(id);
    } catch {
      // ignore
    }
  };

  const handleAddLabeledSamples = async (samples: LabeledSample[]) => {
    setLabeledSamples((prev) => [...samples, ...prev]);
    for (const s of samples) {
      try {
        await saveLabeledSample(s);
      } catch {
        // ignore
      }
    }
  };

  const handleDeleteLabeledSample = async (id: string) => {
    setLabeledSamples((prev) => prev.filter((s) => s.id !== id));
    try {
      await deleteLabeledSample(id);
    } catch {
      // ignore
    }
  };

  const handleClearLabeledSamples = async () => {
    setLabeledSamples([]);
    try {
      await clearLabeledSamples();
    } catch {
      // ignore
    }
  };

  const handleImportModel = async (record: StoredMLModelRecord) => {
    setMlModels((prev) => [record, ...prev]);
    setActiveModelId(record.id);
    try {
      await saveMLModel(record);
    } catch {
      // ignore
    }
  };

  const handleDeleteModel = async (id: string) => {
    setMlModels((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (activeModelId === id) {
        setActiveModelId(next[0]?.id ?? null);
        if (next.length === 0) setClassifierMode("physics");
      }
      return next;
    });
    try {
      await deleteMLModel(id);
    } catch {
      // ignore
    }
  };

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
  const activeModel =
    mlModels.find((m) => m.id === activeModelId) ?? mlModels[0] ?? null;
  const latestEvent =
    liveEvents.length > 0 ? liveEvents[liveEvents.length - 1] : null;

  return (
    <div className="min-h-screen bg-[#0B1117] text-slate-100">
      <TopControlBar
        connectionSource={connectionSource}
        receiverStatus={receiverStatus}
        classifierMode={classifierMode}
        activeModel={activeModel}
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
              activeModelId={activeModelId}
              classifierMode={classifierMode}
              latestEvent={latestEvent}
              onAddLabeledSamples={handleAddLabeledSamples}
              onDeleteLabeledSample={handleDeleteLabeledSample}
              onClearLabeledSamples={handleClearLabeledSamples}
              onImportModel={handleImportModel}
              onActivateModel={(id) => setActiveModelId(id)}
              onDeleteModel={handleDeleteModel}
              onSetClassifierMode={setClassifierMode}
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
