import { beforeEach, describe, expect, it, vi } from "vitest";

import { BIG_BUCK_BUNNY } from "../src/catalog.js";
import { PlaybackController, type DashPlayerLike } from "../src/playback.js";
import { FakeDashPlayer, FakeVideo } from "./helpers/fake-video.js";

function setup(adaptiveSupported: boolean) {
  const video = new FakeVideo();
  const onChange = vi.fn();
  const onError = vi.fn();
  const controller = new PlaybackController({
    video: video.asVideo(),
    clip: BIG_BUCK_BUNNY,
    mediaBaseUrl: "/media",
    adaptiveSupported,
    createDashPlayer: () => new FakeDashPlayer() as unknown as DashPlayerLike,
    onChange,
    onError,
  });
  return { video, controller, onChange, onError };
}

beforeEach(() => {
  FakeDashPlayer.instances = [];
});

describe("player startup wiring", () => {
  it("starts stock dash.js on the DASH manifest when adaptive playback is supported", () => {
    const { controller } = setup(true);
    const snapshot = controller.start("auto");

    expect(FakeDashPlayer.instances).toHaveLength(1);
    expect(FakeDashPlayer.instances[0]!.initCalls).toEqual([
      {
        source: "/media/big-buck-bunny/manifest.mpd",
        autoPlay: false,
        startTime: undefined,
      },
    ]);
    expect(snapshot.mode).toBe("auto");
    expect(snapshot.modeLabel).toBe("Auto quality");
    expect(snapshot.source).toBe("dash");
    expect(snapshot.forcedStandard).toBe(false);
  });

  it("does not autoplay on startup", () => {
    const { controller } = setup(true);
    controller.start();
    expect(FakeDashPlayer.instances[0]!.initCalls[0]!.autoPlay).toBe(false);
  });

  it("falls back to progressive MP4 labeled standard playback without adaptive support", () => {
    const { video, controller } = setup(false);
    const snapshot = controller.start("auto");

    expect(FakeDashPlayer.instances).toHaveLength(0);
    expect(video.src).toBe("/media/big-buck-bunny/progressive.mp4");
    expect(snapshot.mode).toBe("standard");
    expect(snapshot.modeLabel).toBe("Standard playback");
    expect(snapshot.source).toBe("progressive");
    expect(snapshot.forcedStandard).toBe(true);
    expect(snapshot.modeLabel.toLowerCase()).not.toContain("ml");
  });

  it("reports the current dash.js quality once a representation is known", () => {
    const { controller } = setup(true);
    controller.start();
    expect(controller.snapshot().quality).toBe("\u2014");

    FakeDashPlayer.instances[0]!.representation = { height: 360, bandwidth: 783032 };
    FakeDashPlayer.instances[0]!.emit("qualityChangeRendered");
    expect(controller.snapshot().quality).toBe("360p \u00b7 783 kbps");
  });

  it("reports seconds buffered ahead of the playhead", () => {
    const { video, controller } = setup(true);
    controller.start();
    video.currentTime = 2;
    video.bufferedRanges = [[0, 14]];
    expect(controller.snapshot().bufferedLabel).toBe("12.0 s");
  });

  it("labels the progressive file with its resolution in standard playback", () => {
    const { video, controller } = setup(true);
    controller.start("standard");
    video.videoHeight = 720;
    expect(controller.snapshot().quality).toBe("720p");
  });
});

describe("playback mode switching", () => {
  it("switches from auto quality to standard playback and back", () => {
    const { video, controller } = setup(true);
    controller.start("auto");
    const first = FakeDashPlayer.instances[0]!;

    const standard = controller.setMode("standard");
    expect(first.destroyed).toBe(true);
    expect(video.src).toBe("/media/big-buck-bunny/progressive.mp4");
    expect(standard.modeLabel).toBe("Standard playback");
    expect(standard.forcedStandard).toBe(false);

    const auto = controller.setMode("auto");
    expect(FakeDashPlayer.instances).toHaveLength(2);
    expect(FakeDashPlayer.instances[1]!.initCalls[0]!.source).toBe(
      "/media/big-buck-bunny/manifest.mpd",
    );
    expect(video.src).toBe("");
    expect(auto.modeLabel).toBe("Auto quality");
  });

  it("keeps the position and playing state when switching modes", () => {
    const { video, controller } = setup(true);
    controller.start("auto");
    video.currentTime = 42;
    void video.play();

    controller.setMode("standard");
    expect(video.src).toBe("/media/big-buck-bunny/progressive.mp4");
    video.dispatch("loadedmetadata");
    expect(video.currentTime).toBe(42);
    expect(video.paused).toBe(false);
  });

  it("passes the current position to dash.js when switching back to auto quality", () => {
    const { video, controller } = setup(true);
    controller.start("standard");
    video.currentTime = 30;
    void video.play();

    controller.setMode("auto");
    expect(FakeDashPlayer.instances[0]!.initCalls[0]).toEqual({
      source: "/media/big-buck-bunny/manifest.mpd",
      autoPlay: true,
      startTime: 30,
    });
  });

  it("ignores a request for auto quality when adaptive playback is unsupported", () => {
    const { video, controller } = setup(false);
    controller.start("auto");
    const snapshot = controller.setMode("auto");
    expect(FakeDashPlayer.instances).toHaveLength(0);
    expect(snapshot.mode).toBe("standard");
    expect(video.src).toBe("/media/big-buck-bunny/progressive.mp4");
  });

  it("switches to standard playback if dash.js reports an error", () => {
    const { video, controller, onError } = setup(true);
    controller.start("auto");
    FakeDashPlayer.instances[0]!.emit("error");

    expect(controller.getMode()).toBe("standard");
    expect(video.src).toBe("/media/big-buck-bunny/progressive.mp4");
    expect(controller.snapshot().modeLabel).toBe("Standard playback");
    expect(onError).toHaveBeenCalledOnce();
  });
});
