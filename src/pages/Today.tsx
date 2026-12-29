import { useState, useCallback, useEffect, useRef } from "react";
import { 
  generateScript, 
  startRender, 
  getJobStatus, 
  assembleUserData, 
  getBriefing,
  getUserSettings,
  type SegmentStatus,
  type UserSettings
} from "@/lib/api";
import { toast } from "sonner";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { mockScriptJson, mockVideoUrls, mockBrollBySegment } from "@/lib/mockData";
import { Terminal, Shield } from "lucide-react";
import { useDevMode } from "@/lib/devMode";

import SegmentTimeline from "@/components/today/SegmentTimeline";
import VideoStage from "@/components/today/VideoStage";
import ActionPanel from "@/components/today/ActionPanel";
import BriefControls from "@/components/today/BriefControls";
import BriefEmptyState from "@/components/today/BriefEmptyState";
import ShareDialog from "@/components/share/ShareDialog";
import EvidenceDrawer from "@/components/today/EvidenceDrawer";
import VoiceOverlay from "@/components/today/VoiceOverlay";

type AppState = "idle" | "generating" | "script_ready" | "rendering" | "ready" | "playing" | "paused";

// Stable per-page-load id for the dev console footer.
const SESSION_DISPLAY_ID = Math.random().toString(36).substring(7);

export default function Today() {
  const [searchParams] = useSearchParams();
  const urlScriptId = searchParams.get("script_id");
  const urlJobId = searchParams.get("job_id");
  const urlSeg = searchParams.get("seg");

  const { isDevMode } = useDevMode();
  const [appState, setAppState] = useState<AppState>("idle");
  const [useMock, setUseMock] = useState(!isDevMode);
  const [scriptId, setScriptId] = useState<string | null>(null);
  const [scriptJson, setScriptJson] = useState<any>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [_jobStatus, setJobStatus] = useState<string | null>(null);
  const [progress, setProgress] = useState<any>(null);
  const [segments, setSegments] = useState<SegmentStatus[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [_errors, setErrors] = useState<string[]>([]);
  const [apiKey] = useState("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [evidenceSourceId, setEvidenceSourceId] = useState<string | null>(null);
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const rawProfileId = localStorage.getItem("selectedProfileId");
  const selectedProfileId = rawProfileId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawProfileId) ? rawProfileId : null;

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setHasSession(!!session || isDevMode);
      if (session) getUserSettings().then(setSettings).catch(() => {});
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => setHasSession(!!s || isDevMode));
    return () => subscription.unsubscribe();
  }, [isDevMode]);

  const addError = (e: string) => setErrors((prev) => [...prev, e]);

  const handleSync = async () => {
    setIsSyncing(true);
    try {
      await assembleUserData();
    } catch (e: any) {
      addError("Sync failed: " + e.message);
    } finally {
      setIsSyncing(false);
    }
  };

  const startPolling = useCallback((jobIdToPoll: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const status = await getJobStatus(jobIdToPoll);
        setJobStatus(status.status);
        setSegments(status.segments);
        if (status.progress) setProgress(status.progress);
        if (status.status === "complete" || status.status === "failed") {
          if (pollRef.current) clearInterval(pollRef.current);
          setAppState(status.status === "complete" ? "ready" : "script_ready");
          
           if (status.status === "complete" && settings?.notification_prefs?.genComplete) {
            toast.success("Briefing Rendered");
          } else if (status.status === "failed" && settings?.notification_prefs?.genError) {
            toast.error("Render Failed");
          }
        }
      } catch (e: any) {
        addError("Polling error: " + e.message);
      }
    }, 3000);
  }, [settings?.notification_prefs?.genComplete, settings?.notification_prefs?.genError]);

  useEffect(() => {
    if (urlScriptId) {
      setUseMock(false);
      const loadBriefing = async () => {
        try {
          const res = await getBriefing(urlScriptId);
          setScriptId(res.script.id);
          setScriptJson(res.script.script_json);
          
          const activeJobId = urlJobId || res.latest_job?.id;

          if (activeJobId) {
            setJobId(activeJobId);
            const status = await getJobStatus(activeJobId);
            setJobStatus(status.status);
            setSegments(status.segments);
            if (status.progress) setProgress(status.progress);
            
            if ((status.status as string) === "queued" || status.status === "rendering") {
              setAppState("rendering");
              startPolling(activeJobId);
            } else {
              setAppState(status.status === "complete" ? "ready" : "script_ready");
            }
          } else {
            const initialSegs: SegmentStatus[] = res.script.script_json.timeline_segments.map((t: any) => ({
              segment_id: t.segment_id,
              avatar_video_url: null, b_roll_image_url: null, ui_action_card: t.ui_action_card,
              dialogue: t.dialogue, grounding_source_id: t.grounding_source_id,
              status: "queued", error: null,
            }));
            setSegments(initialSegs);
            setAppState("script_ready");
          }

          if (urlSeg) {
             const requestedIdx = parseInt(urlSeg, 10);
             if (!isNaN(requestedIdx)) {
               setCurrentIdx(Math.min(requestedIdx, res.script.script_json.timeline_segments.length - 1));
             }
          }
        } catch (err: any) {
          addError("Failed to load briefing: " + err.message);
        }
      };
      loadBriefing();
    }
  }, [urlScriptId, urlJobId, urlSeg, startPolling]);

  const handleGenerateScript = useCallback(async () => {
    setAppState("generating");
    setErrors([]);
    setScriptJson(null);
    setSegments([]);
    
    try {
      if (useMock) {
        await new Promise(r => setTimeout(r, 1500));
        setScriptId(crypto.randomUUID());
        setScriptJson(mockScriptJson);
        const mockSegs: SegmentStatus[] = mockScriptJson.timeline_segments.map((t) => ({
          segment_id: t.segment_id,
          avatar_video_url: null,
          b_roll_image_url: null,
          ui_action_card: t.ui_action_card,
          dialogue: t.dialogue,
          grounding_source_id: t.grounding_source_id,
          status: "queued",
          error: null,
        }));
        setSegments(mockSegs);
        setCurrentIdx(0);
        setAppState("script_ready");
      } else {
        if (!apiKey && !hasSession) throw new Error("Authentication required for live mode");

        const assembled = await assembleUserData();
        const res = await generateScript({ 
          user_data: assembled.user_data,
          profile_id: selectedProfileId || undefined
        });
        setScriptId(res.script_id);
        setScriptJson(res.script_json);
        
        const initialSegs: SegmentStatus[] = (res.script_json as any).timeline_segments.map((t: any) => ({
          segment_id: t.segment_id,
          avatar_video_url: null,
          b_roll_image_url: null,
          ui_action_card: t.ui_action_card,
          dialogue: t.dialogue,
          grounding_source_id: t.grounding_source_id,
          status: "queued",
          error: null,
        }));
        setSegments(initialSegs);
        setAppState("script_ready");
      }
    } catch (e: any) {
      addError(e.message);
      setAppState("idle");
    }
  }, [useMock, apiKey, hasSession, selectedProfileId]);

  const handleRender = useCallback(async () => {
    if (!scriptId) return;
    setAppState("rendering");
    try {
      if (useMock) {
        for (let i = 0; i < segments.length; i++) {
          setSegments(prev => prev.map((s, idx) => idx === i ? { ...s, status: "rendering" } : s));
          await new Promise(r => setTimeout(r, 600));
          setSegments(prev => prev.map((s, idx) => idx === i ? { 
            ...s, 
            status: "complete",
            avatar_video_url: null,
            b_roll_image_url: mockBrollBySegment[i] || mockVideoUrls[i % mockVideoUrls.length],
          } : s));
          setProgress({ percent_complete: Math.round(((i + 1) / segments.length) * 100), complete: i + 1, total: segments.length });
        }
        setJobStatus("complete");
        setAppState("ready");
      } else {
        const res = await startRender(scriptId);
        setJobId(res.job_id);
        setJobStatus("rendering");
        startPolling(res.job_id);
      }
    } catch (e: any) {
      addError(e.message);
      setAppState("script_ready");
    }
  }, [scriptId, useMock, segments, startPolling]);

  const handleVideoEnd = () => {
    if (currentIdx < segments.length - 1) {
      setCurrentIdx(currentIdx + 1);
      // Stay playing — auto-advance to next segment
    } else {
      setAppState("ready");
    }
  };

  const handlePlay = () => {
    setAppState("playing");
    setCurrentIdx(0);
  };

  const handleTogglePause = () => {
    if (appState === "playing") {
      setAppState("paused");
    } else if (appState === "paused") {
      setAppState("playing");
    }
  };

  const handlePrev = () => {
    setCurrentIdx(prev => Math.max(prev - 1, 0));
  };

  const handleNext = () => {
    setCurrentIdx(prev => Math.min(prev + 1, segments.length - 1));
  };

  const handleSegmentSelect = (idx: number) => {
    setCurrentIdx(idx);
    // If we're in ready state and user clicks a segment, pause there for review
    if (appState === "ready") {
      setAppState("paused");
    }
  };

  const handleResume = () => {
    setAppState("playing");
  };

  const currentSegment = segments[currentIdx];

  const handleVoiceCommand = (command: "pause" | "resume" | "repeat" | "skip" | "next" | "previous") => {
    switch (command) {
      case "pause": setAppState("paused"); break;
      case "resume": setAppState("playing"); break;
      case "repeat": setCurrentIdx(prev => prev); break;
      case "skip": case "next": handleNext(); break;
      case "previous": handlePrev(); break;
    }
  };

  // Fallback to curated b-roll when DB segment has no image or a generic placeholder
  const resolvedBRollUrl = (() => {
    const url = currentSegment?.b_roll_image_url;
    if (url && !url.includes("picsum.photos")) return url;
    return mockBrollBySegment[currentIdx] || mockBrollBySegment[currentIdx % mockBrollBySegment.length];
  })();
  return (
    <div className="flex flex-col h-full bg-[#0B0E14] overflow-hidden animate-in fade-in duration-1000">
      
      {/* 3-COLUMN BRIEFING ENGINE */}
      <div className="flex-1 grid grid-cols-12 overflow-hidden px-1">
        
        {/* COL 1: STRATEGIC TIMELINE */}
        <div className="col-span-3 h-full overflow-hidden border-r border-white/5">
          <SegmentTimeline 
            segments={segments.map((s, i) => ({
              ...s,
              segment_type: (scriptJson as any)?.timeline_segments?.[i]?.segment_type
            }))} 
            currentIndex={currentIdx} 
            onSelect={handleSegmentSelect} 
          />
        </div>

        {/* COL 2: NEURAL STAGE */}
        <div className="col-span-6 flex flex-col overflow-hidden relative p-10 space-y-8 bg-gradient-to-b from-[#0B0E14] to-black/40">
          {segments.length === 0 ? (
            <BriefEmptyState 
              onGenerate={handleGenerateScript} 
              isGenerating={appState === "generating"} 
            />
          ) : (
            <>
              <VideoStage
                videoUrl={currentSegment?.avatar_video_url}
                bRollUrl={resolvedBRollUrl}
                status={currentSegment?.status}
                progress={progress}
                onEnded={handleVideoEnd}
                onSkip={() => setCurrentIdx(prev => Math.min(prev + 1, segments.length - 1))}
                isPlaying={appState === "playing"}
                isPaused={appState === "paused"}
                onTogglePause={handleTogglePause}
                onPrev={handlePrev}
                onNext={handleNext}
                onResume={handleResume}
                segmentLabel={`SEGMENT_0${currentIdx + 1}`}
                dialogue={currentSegment?.dialogue || ""}
                currentIndex={currentIdx}
                totalSegments={segments.length}
              />
            </>
          )}
        </div>

        {/* COL 3: INTELLIGENCE CONTEXT */}
        <div className="col-span-3 h-full overflow-hidden border-l border-white/5">
          <ActionPanel 
            card={currentSegment?.ui_action_card} 
            dialogue={currentSegment?.dialogue || ""} 
            scriptId={scriptId}
            segmentId={currentSegment?.segment_id}
            onEvidenceClick={(sourceId) => setEvidenceSourceId(sourceId)}
          />
        </div>
      </div>

      {/* FOOTER CONTROLS */}
      {segments.length > 0 && (
        <BriefControls 
          state={appState}
          onGenerate={handleGenerateScript}
          onRender={handleRender}
          onPlay={handlePlay}
          onSync={handleSync}
          isSyncing={isSyncing}
          onShare={() => setIsShareOpen(true)}
          onTogglePause={handleTogglePause}
          onPrev={handlePrev}
          onNext={handleNext}
          currentIndex={currentIdx}
          totalSegments={segments.length}
        />
      )}

      {/* DEV CONSOLE (SLIM) */}
      {isDevMode && (
        <div className="bg-black/80 px-10 py-2 border-t border-white/5 flex items-center justify-between">
           <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                 <Terminal className="w-3 h-3 text-[#5789FF]" />
                 <span className="text-[9px] font-black uppercase tracking-widest text-[#5789FF]">Dev Parity Console</span>
              </div>
              <div className="flex items-center gap-4">
                 <button onClick={() => setUseMock(!useMock)} className="text-[9px] font-bold text-white/30 hover:text-white transition-colors uppercase">
                    MOCK: {useMock ? "FORCE_ENABLE" : "INACTIVE"}
                 </button>
              </div>
           </div>
           <div className="flex items-center gap-4">
              <Shield className="w-3 h-3 text-emerald-500" />
              <span className="text-[9px] font-mono text-white/10 uppercase tracking-tighter">Session_ID: {SESSION_DISPLAY_ID}</span>
           </div>
        </div>
      )}

      {/* Voice Interaction Mic Button */}
      {(appState === "playing" || appState === "paused") && (
        <button
          onClick={() => {
            if (appState === "playing") setAppState("paused");
            setIsVoiceOpen(true);
          }}
          className="fixed bottom-24 right-8 z-40 w-14 h-14 rounded-full bg-[#5789FF]/20 border border-[#5789FF]/30 flex items-center justify-center hover:bg-[#5789FF]/40 hover:scale-110 transition-all shadow-[0_0_30px_rgba(87,137,255,0.2)]"
          title="Ask about this briefing"
        >
          <svg className="w-6 h-6 text-[#5789FF]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
          </svg>
        </button>
      )}

      <VoiceOverlay
        isOpen={isVoiceOpen}
        onClose={() => setIsVoiceOpen(false)}
        scriptId={scriptId}
        currentSegmentId={currentSegment?.segment_id ?? null}
        currentDialogue={currentSegment?.dialogue || ""}
        contextSegments={segments.slice(
          Math.max(0, currentIdx - 1),
          Math.min(segments.length, currentIdx + 2)
        ).map(s => ({ segment_id: s.segment_id, dialogue: s.dialogue }))}
        onCommand={handleVoiceCommand}
      />

      <ShareDialog
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        scriptId={scriptId}
        jobId={jobId}
      />

      <EvidenceDrawer
        sourceId={evidenceSourceId}
        onClose={() => setEvidenceSourceId(null)}
      />
    </div>
  );
}