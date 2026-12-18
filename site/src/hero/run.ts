// The run as a list of timed state changes. The board renders whatever state it
// is given; this module decides when the state moves on. Every visual is
// derived from the state, so jumping to the end and replaying are exact.

import { useCallback, useEffect, useRef, useState } from "react";
import { JOINT_TIMES, LANDINGS, T, keystrokes, type JointState } from "../data/script";

/** idle: the hub waits, unassembled; assemble: it puts itself together before the input types */
export type Phase = "idle" | "assemble" | "typing" | "launch" | "board" | "done";

export interface RunState {
  phase: Phase;
  /** characters of the demo input shown in the pill */
  typed: number;
  /** the input reads as a username: its hub tile is lit */
  lit: boolean;
  /** the Enter keycap is down */
  pressed: boolean;
  /** how many of LANDINGS are on the board (the seed is the first) */
  landed: number;
  /** quill.example shows the finding Mail security reported */
  quill: boolean;
  joints: JointState[];
  /** true when the state was set without playing: nothing animates into it */
  instant: boolean;
}

const IDLE_JOINTS: JointState[] = JOINT_TIMES.map(() => "idle");

const INITIAL: RunState = { phase: "idle", typed: 0, lit: false, pressed: false, landed: 0, quill: false, joints: IDLE_JOINTS, instant: true };

const FINAL: RunState = {
  phase: "done",
  typed: 0,
  lit: true,
  pressed: false,
  landed: LANDINGS.length,
  quill: true,
  joints: JOINT_TIMES.map(() => "done"),
  instant: true,
};

interface Step {
  at: number;
  apply: (s: RunState) => RunState;
}

function setJoint(s: RunState, i: number, v: JointState): RunState {
  const joints = s.joints.slice();
  joints[i] = v;
  return { ...s, joints };
}

function buildSteps(): Step[] {
  const steps: Step[] = [];
  keystrokes().forEach((at, i) => {
    steps.push({ at, apply: (s) => ({ ...s, phase: "typing", typed: i + 1, lit: i + 1 >= T.detectAfter }) });
  });
  steps.push({ at: T.enter, apply: (s) => ({ ...s, pressed: true }) });
  steps.push({ at: T.enter + 120, apply: (s) => ({ ...s, pressed: false }) });
  steps.push({ at: T.launch, apply: (s) => ({ ...s, phase: "launch" }) });
  LANDINGS.forEach((l, i) => {
    steps.push({ at: l.at, apply: (s) => ({ ...s, phase: "board", landed: Math.max(s.landed, i + 1) }) });
  });
  JOINT_TIMES.forEach(([start, done], i) => {
    steps.push({ at: start, apply: (s) => setJoint(s, i, "running") });
    steps.push({ at: done, apply: (s) => setJoint(s, i, "done") });
  });
  steps.push({ at: T.quillFinding, apply: (s) => ({ ...s, quill: true }) });
  steps.push({ at: T.end, apply: () => ({ ...FINAL, instant: false }) });
  // the hub assembles first: every step waits for it
  for (const step of steps) step.at += T.leadIn;
  return steps.sort((a, b) => a.at - b.at);
}

const STEPS = buildSteps();

/** Plays the run once, and lets the page jump to the end or play it again. */
export function useRun(startFinal: boolean) {
  const [state, setState] = useState<RunState>(startFinal ? FINAL : INITIAL);
  const timer = useRef(0);
  const playing = useRef(false);

  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    playing.current = false;
  }, []);

  const play = useCallback(() => {
    stop();
    playing.current = true;
    const t0 = performance.now();
    let i = 0;
    const tick = () => {
      const now = performance.now() - t0;
      const due: Step[] = [];
      while (i < STEPS.length && STEPS[i].at <= now) due.push(STEPS[i++]);
      if (due.length) setState((s) => due.reduce<RunState>((acc, step) => step.apply(acc), { ...s, instant: false }));
      if (i < STEPS.length) timer.current = window.setTimeout(tick, Math.max(0, STEPS[i].at - (performance.now() - t0)));
      else playing.current = false;
    };
    setState({ ...INITIAL, phase: "assemble", instant: false });
    timer.current = window.setTimeout(tick, STEPS[0].at);
  }, [stop]);

  /** Show the finished board at once. */
  const finish = useCallback(() => {
    stop();
    setState((s) => (s.phase === "done" ? s : FINAL));
  }, [stop]);

  const reset = useCallback(() => {
    stop();
    setState(INITIAL);
  }, [stop]);

  const isPlaying = useCallback(() => playing.current, []);

  useEffect(() => stop, [stop]);

  return { state, play, finish, reset, isPlaying };
}
