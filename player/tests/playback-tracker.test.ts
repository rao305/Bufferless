import { describe, expect, it } from "vitest";

import {
  PlaybackTracker,
  type EmittedPlaybackEvent,
  type PlaybackSignalType,
} from "../src/instrumentation/playback-tracker.js";

function run(
  tracker: PlaybackTracker,
  steps: Array<[PlaybackSignalType, number, number?]>,
): EmittedPlaybackEvent[] {
  const events: EmittedPlaybackEvent[] = [];
  for (const [type, tMs, mediaTimeS] of steps) {
    events.push(...tracker.handle({ type, tMs, mediaTimeS: mediaTimeS ?? 0 }));
  }
  return events;
}

function labels(events: EmittedPlaybackEvent[]): string[] {
  return events.map((event) => event.type + ":" + event.phase);
}

describe("playback event classification", () => {
  it("records startup from the play attempt to the first playing event", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 100],
      ["waiting", 150],
      ["playing", 480, 0],
    ]);
    expect(labels(events)).toEqual(["startup:start", "startup:end"]);
    expect(events[1]!.attemptToFirstFrameMs).toBe(380);
    expect(events[1]!.durationMs).toBe(380);
  });

  it("does not count waiting before the first frame as a rebuffer", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["waiting", 10],
      ["waiting", 20],
      ["playing", 300],
    ]);
    expect(events.some((event) => event.type === "rebuffer")).toBe(false);
  });

  it("records a user pause and its resume without a rebuffer", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["pause", 3000, 2.8],
      ["waiting", 3010],
      ["play", 5000, 2.8],
      ["playing", 5020, 2.8],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "user_pause:start",
      "user_pause:end",
    ]);
    expect(events[3]!.durationMs).toBe(2000);
  });

  it("records a seek and ignores waiting while seeking", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["seeking", 4000, 3.8],
      ["waiting", 4010],
      ["seeked", 4300, 120],
      ["playing", 4350, 120],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "seek:start",
      "seek:end",
    ]);
    const seekEnd = events[3]!;
    expect(seekEnd.fromMediaTimeS).toBe(3.8);
    expect(seekEnd.toMediaTimeS).toBe(120);
    expect(seekEnd.durationMs).toBe(300);
  });

  it("does not turn a pause fired during a seek into a user pause", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["seeking", 1000, 1],
      ["pause", 1001, 1],
      ["seeked", 1100, 60],
      ["playing", 1150, 60],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "seek:start",
      "seek:end",
    ]);
  });

  it("records background periods separately from stalls", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["hidden", 2000],
      ["waiting", 2500],
      ["visible", 6000],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "background:start",
      "background:end",
    ]);
    expect(events[3]!.durationMs).toBe(4000);
  });

  it("records a genuine stall with its duration", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["waiting", 5000, 4.8],
      ["waiting", 5200, 4.8],
      ["playing", 6500, 4.8],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "rebuffer:start",
      "rebuffer:end",
    ]);
    expect(events[3]!.durationMs).toBe(1500);
    expect(events[2]!.mediaTimeS).toBe(4.8);
  });

  it("cancels a stall when the viewer pauses during it", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["waiting", 5000],
      ["pause", 5400],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "rebuffer:start",
      "rebuffer:cancel",
      "user_pause:start",
    ]);
    expect(events[3]!.reason).toBe("user_pause");
    expect(events[3]!.durationMs).toBe(400);
  });

  it("cancels a stall when the viewer seeks during it", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["waiting", 5000],
      ["seeking", 5300],
      ["seeked", 5600, 30],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "rebuffer:start",
      "rebuffer:cancel",
      "seek:start",
      "seek:end",
    ]);
    expect(events[3]!.reason).toBe("seek");
  });

  it("cancels startup when the viewer pauses before the first frame", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["pause", 100],
      ["play", 1000],
      ["playing", 1200],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:cancel",
      "user_pause:start",
      "user_pause:end",
      "startup:start",
      "startup:end",
    ]);
    expect(events[5]!.attemptToFirstFrameMs).toBe(200);
  });

  it("does not record the pause at the end of the video as a user pause", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["ended", 9000],
      ["pause", 9000],
    ]);
    expect(events.some((event) => event.type === "user_pause")).toBe(false);
  });

  it("counts played time only while frames are advancing", () => {
    const tracker = new PlaybackTracker();
    run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["waiting", 1200],
      ["playing", 2200],
      ["pause", 3200],
      ["play", 8200],
      ["playing", 8200],
    ]);
    expect(tracker.getPlayedDurationMs(9200)).toBe(3000);
  });

  it("closes open intervals when the source changes", () => {
    const tracker = new PlaybackTracker();
    const events = run(tracker, [
      ["play", 0],
      ["playing", 200],
      ["pause", 1000],
      ["reset", 1500],
    ]);
    expect(labels(events)).toEqual([
      "startup:start",
      "startup:end",
      "user_pause:start",
      "user_pause:cancel",
    ]);
    expect(tracker.getState().started).toBe(false);
  });
});
