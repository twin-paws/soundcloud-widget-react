// Widget lifecycle: window.SC is installed before each render, so useScript
// takes the already-loaded path and SC.Widget() is created on the first
// post-mount effect flush.
import React, { StrictMode, createRef } from "react";
import { render, act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCWidget } from "../SCWidget";
import { SCWidgetEvents } from "../types";
import type { SCWidgetRef, SCAudioEventPayload } from "../types";
import { installSC, type MockWidget } from "./helpers";

const URL = "https://soundcloud.com/artist/track";
// Wire values from SC.Widget.Events, independent of the public React enum.
const ALL_EVENTS = [
  "ready", "play", "pause", "finish", "seek", "error", "playProgress",
  "loadProgress", "buyClicked", "downloadClicked", "sharePanelOpened",
];

let sc: ReturnType<typeof installSC>;

beforeEach(() => {
  sc = installSC();
});

async function flush() {
  await act(async () => {});
}

function lastWidget(): MockWidget {
  expect(sc.created.length).toBeGreaterThan(0);
  return sc.created[sc.created.length - 1];
}

describe("widget initialization and event binding", () => {
  it("creates the widget and binds all 11 documented events", async () => {
    render(<SCWidget url={URL} />);
    await flush();
    expect(sc.Widget).toHaveBeenCalledTimes(1);
    const mock = lastWidget();
    expect(mock.boundEvents().sort()).toEqual([...ALL_EVENTS].sort());
  });

  it("unbinds every bound event on unmount", async () => {
    const { unmount } = render(<SCWidget url={URL} />);
    await flush();
    const mock = lastWidget();
    unmount();
    expect(mock.boundEvents()).toEqual([]);
    expect(mock.widget.unbind).toHaveBeenCalledTimes(ALL_EVENTS.length);
  });

  it("is StrictMode-safe: no leftover bindings after unmount", async () => {
    const { unmount } = render(
      <StrictMode>
        <SCWidget url={URL} />
      </StrictMode>
    );
    await flush();
    unmount();
    for (const mock of sc.created) {
      expect(mock.boundEvents()).toEqual([]);
    }
  });

  it("re-initializes cleanly on remount", async () => {
    const { unmount } = render(<SCWidget url={URL} />);
    await flush();
    unmount();
    render(<SCWidget url={URL} />);
    await flush();
    expect(sc.Widget).toHaveBeenCalledTimes(2);
    expect(lastWidget().boundEvents().sort()).toEqual([...ALL_EVENTS].sort());
  });
});

describe("event handlers", () => {
  it("calls both the named prop and the onEvent entry with the payload", async () => {
    const onPlay = vi.fn();
    const onEventPlay = vi.fn();
    render(
      <SCWidget
        url={URL}
        onPlay={onPlay}
        onEvent={{ [SCWidgetEvents.PLAY]: onEventPlay }}
      />
    );
    await flush();
    const payload: SCAudioEventPayload = {
      relativePosition: 0.5,
      loadProgress: 1,
      currentPosition: 60000,
    };
    lastWidget().emit(SCWidgetEvents.PLAY, payload);
    expect(onPlay).toHaveBeenCalledWith(payload);
    expect(onEventPlay).toHaveBeenCalledWith(payload);
  });

  it("passes the widget instance to onReady", async () => {
    const onReady = vi.fn();
    render(<SCWidget url={URL} onReady={onReady} />);
    await flush();
    lastWidget().emit(SCWidgetEvents.READY);
    const passed = onReady.mock.calls[0][0].widget;
    expect(typeof passed.play).toBe("function");
    expect(typeof passed.load).toBe("function");
  });

  it("uses the latest callback without re-binding (no stale closures)", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<SCWidget url={URL} onPlay={first} />);
    await flush();
    const mock = lastWidget();
    const bindCount = mock.widget.bind.mock.calls.length;
    rerender(<SCWidget url={URL} onPlay={second} />);
    await flush();
    expect(mock.widget.bind.mock.calls.length).toBe(bindCount);
    mock.emit(SCWidgetEvents.PLAY, { relativePosition: 0, loadProgress: 0, currentPosition: 0 });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("url/param changes go through widget.load()", () => {
  it("calls widget.load with snake_case params when the url changes", async () => {
    const { rerender } = render(<SCWidget url={URL} autoPlay={false} />);
    await flush();
    const mock = lastWidget();
    rerender(<SCWidget url={`${URL}-2`} autoPlay={true} showTeaser={false} />);
    await flush();
    await waitFor(() => expect(mock.widget.load).toHaveBeenCalled());
    const calls = mock.widget.load.mock.calls;
    const [loadedUrl, opts] = calls[calls.length - 1];
    expect(loadedUrl).toBe(`${URL}-2`);
    expect(opts).toMatchObject({ auto_play: true, show_teaser: false });
    expect(opts).not.toHaveProperty("autoPlay");
    expect(opts).not.toHaveProperty("showTeaser");
  });

  it("does NOT rewrite the iframe src on url/param change (no iframe reload)", async () => {
    const { container, rerender } = render(<SCWidget url={URL} color="ff5500" />);
    await flush();
    const iframe = container.querySelector("iframe")!;
    const initialSrc = iframe.getAttribute("src");
    rerender(<SCWidget url={`${URL}-2`} color="00a99d" />);
    await flush();
    expect(iframe.getAttribute("src")).toBe(initialSrc);
    expect(lastWidget().widget.load).toHaveBeenCalled();
  });

  it("applies a url change that happens before the script is ready at init time", async () => {
    // Both renders happen before the script-loaded state flushes.
    const { rerender } = render(<SCWidget url={URL} />);
    rerender(<SCWidget url={`${URL}-changed`} autoPlay={true} />);
    await flush();
    const mock = lastWidget();
    await waitFor(() =>
      expect(mock.widget.load).toHaveBeenCalledWith(
        `${URL}-changed`,
        expect.objectContaining({ auto_play: true })
      )
    );
  });

  it("calls widget.load when only a player param changes", async () => {
    const { rerender } = render(<SCWidget url={URL} color="ff5500" />);
    await flush();
    const mock = lastWidget();
    rerender(<SCWidget url={URL} color="00a99d" />);
    await flush();
    expect(mock.widget.load).toHaveBeenCalledTimes(1);
    const [resource, options] = mock.widget.load.mock.calls[0];
    expect(new URLSearchParams("url=" + resource).get("color")).toBe("00a99d");
    expect(options).not.toHaveProperty("color");
  });
});

describe("trackId / playlistId embed resource", () => {
  it("builds the official api.soundcloud.com tracks URL into the iframe src", () => {
    const { container } = render(<SCWidget trackId={308946187} />);
    const src = new window.URL(container.querySelector("iframe")!.getAttribute("src")!);
    expect(src.origin + src.pathname).toBe("https://w.soundcloud.com/player/");
    expect(src.searchParams.get("url")).toBe("https://api.soundcloud.com/tracks/308946187");
  });

  it("trackId wins over url", () => {
    const { container } = render(
      <SCWidget trackId={1} url="https://soundcloud.com/artist/track" />
    );
    const src = new window.URL(container.querySelector("iframe")!.getAttribute("src")!);
    expect(src.searchParams.get("url")).toBe("https://api.soundcloud.com/tracks/1");
  });

  it("playlistId embeds playlists resource", () => {
    const { container } = render(<SCWidget playlistId={99} />);
    const src = new window.URL(container.querySelector("iframe")!.getAttribute("src")!);
    expect(src.searchParams.get("url")).toBe("https://api.soundcloud.com/playlists/99");
  });

  it("strips a soundcloud:tracks: URN", () => {
    const { container } = render(<SCWidget trackId="soundcloud:tracks:42" />);
    const src = new window.URL(container.querySelector("iframe")!.getAttribute("src")!);
    expect(src.searchParams.get("url")).toBe("https://api.soundcloud.com/tracks/42");
  });

  it("renders nothing (does not throw) when no source is set", () => {
    const { container } = render(<SCWidget />);
    expect(container.querySelector("iframe")).toBeNull();
  });
});

describe("iframe rendering", () => {
  it("renders params into the iframe src as snake_case query params", async () => {
    const { container } = render(
      <SCWidget url={URL} autoPlay={true} hideRelated={true} color="ff5500" />
    );
    const iframe = container.querySelector("iframe")!;
    const src = new window.URL(iframe.getAttribute("src")!);
    expect(src.origin + src.pathname).toBe("https://w.soundcloud.com/player/");
    expect(src.searchParams.get("url")).toBe(URL);
    expect(src.searchParams.get("auto_play")).toBe("true");
    expect(src.searchParams.get("hide_related")).toBe("true");
    expect(src.searchParams.get("color")).toBe("ff5500");
  });

  it("applies width/height defaults and allow=autoplay", () => {
    const { container } = render(<SCWidget url={URL} />);
    const iframe = container.querySelector("iframe")!;
    expect(iframe.getAttribute("width")).toBe("100%");
    expect(iframe.getAttribute("height")).toBe("166");
    expect(iframe.getAttribute("allow")).toBe("autoplay");
  });

  it("hidden mode renders a 1x1 invisible iframe and ignores layout props", () => {
    const { container } = render(
      <SCWidget url={URL} hidden width={500} height={300} className="big" />
    );
    const iframe = container.querySelector("iframe")!;
    expect(iframe.getAttribute("width")).toBeNull();
    expect(iframe.getAttribute("class")).toBeNull();
    expect(iframe.style.visibility).toBe("hidden");
    expect(iframe.style.pointerEvents).toBe("none");
  });
});

describe("imperative ref API", () => {
  it("ref.load translates camelCase params to snake_case", async () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await flush();
    const mock = lastWidget();
    ref.current!.load(`${URL}-next`, { autoPlay: true, showUser: false, callback: () => {} });
    expect(mock.widget.load).toHaveBeenCalledWith(
      `${URL}-next`,
      expect.objectContaining({ auto_play: true, show_user: false }),
    );
    const opts = mock.widget.load.mock.calls[0][1] as Record<string, unknown>;
    expect(opts).not.toHaveProperty("autoPlay");
    expect(opts).toHaveProperty("callback");
  });

  it("onReady widget.load also translates camelCase", async () => {
    const onReady = vi.fn();
    render(<SCWidget url={URL} onReady={onReady} />);
    await flush();
    lastWidget().emit(SCWidgetEvents.READY);
    const publicWidget = onReady.mock.calls[0][0].widget;
    publicWidget.load(`${URL}-from-ready`, { autoPlay: true });
    expect(lastWidget().widget.load).toHaveBeenCalledWith(
      `${URL}-from-ready`,
      expect.objectContaining({ auto_play: true }),
    );
  });

  it("proxies control methods to the widget", async () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await flush();
    const mock = lastWidget();
    ref.current!.play();
    ref.current!.seekTo(5000);
    ref.current!.setVolume(80);
    ref.current!.skip(2);
    expect(mock.widget.play).toHaveBeenCalledTimes(1);
    expect(mock.widget.seekTo).toHaveBeenCalledWith(5000);
    expect(mock.widget.setVolume).toHaveBeenCalledWith(80);
    expect(mock.widget.skip).toHaveBeenCalledWith(2);
  });

  it("callback getters invoke the callback exactly once with the widget's value", async () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await flush();
    const volumeCb = vi.fn();
    const durationCb = vi.fn();
    const pausedCb = vi.fn();
    ref.current!.getVolume(volumeCb);
    ref.current!.getDuration(durationCb);
    ref.current!.isPaused(pausedCb);
    expect(volumeCb).toHaveBeenCalledTimes(1);
    expect(volumeCb).toHaveBeenCalledWith(42);
    expect(durationCb).toHaveBeenCalledTimes(1);
    expect(durationCb).toHaveBeenCalledWith(123456);
    expect(pausedCb).toHaveBeenCalledTimes(1);
    expect(pausedCb).toHaveBeenCalledWith(true);
  });

  it("callback getters fall back to defaults exactly once before the widget exists", () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    const volumeCb = vi.fn();
    ref.current!.getVolume(volumeCb);
    expect(volumeCb).toHaveBeenCalledTimes(1);
    expect(volumeCb).toHaveBeenCalledWith(0);
  });

  it("resolves Promise getters with the widget's values", async () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await flush();
    await expect(ref.current!.getDurationAsync()).resolves.toBe(123456);
    await expect(ref.current!.getVolumeAsync()).resolves.toBe(42);
    await expect(ref.current!.isPausedAsync()).resolves.toBe(true);
    await expect(ref.current!.getCurrentSoundAsync()).resolves.toMatchObject({
      title: "Test Track",
    });
  });

  it("Promise getters resolve with defaults before the widget exists", async () => {
    // No flush: the widget has not been created yet.
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await expect(ref.current!.getDurationAsync()).resolves.toBe(0);
    await expect(ref.current!.isPausedAsync()).resolves.toBe(true);
  });
});

describe("SoundCloud player protocol", () => {
  it.each([
    ["playProgress", "play_progress", "onPlayProgress"],
    ["loadProgress", "load_progress", "onLoadProgress"],
    ["buyClicked", "click_buy", "onClickBuy"],
    ["downloadClicked", "click_download", "onClickDownload"],
    ["sharePanelOpened", "open_share_panel", "onOpenSharePanel"],
  ] as const)("forwards %s to both listener styles", async (wire, key, prop) => {
    const named = vi.fn();
    const generic = vi.fn();
    render(<SCWidget url={URL} {...{ [prop]: named }} onEvent={{ [key]: generic }} />);
    await flush();
    lastWidget().emit(wire, { currentPosition: 3200 });
    expect(named).toHaveBeenCalledTimes(1);
    expect(generic).toHaveBeenCalledTimes(1);
  });

  it("maps public bind/unbind and passes native names through", async () => {
    const onReady = vi.fn();
    render(<SCWidget url={URL} onReady={onReady} />);
    await flush();
    const raw = lastWidget();
    raw.emit("ready");
    const widget = onReady.mock.calls[0][0].widget;
    const listener = vi.fn();
    widget.bind(SCWidgetEvents.PLAY_PROGRESS, listener);
    raw.emit("playProgress");
    widget.unbind(SCWidgetEvents.PLAY_PROGRESS);
    raw.emit("playProgress");
    widget.bind("downloadClicked", listener);
    raw.emit("downloadClicked");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps color and nested URL parameters intact in the player load serializer", async () => {
    const ref = createRef<SCWidgetRef>();
    render(<SCWidget ref={ref} url={URL} />);
    await flush();
    const url = URL + "?secret_token=s-123&other=a%20b#t=5";
    ref.current!.load(url, { color: "#00a99d", startTrack: 2, autoPlay: false });
    const [resource, options] = lastWidget().widget.load.mock.calls[0];
    // api.js concatenates the resource verbatim and coerces non-index options to booleans.
    const query = Object.entries(options).map(([k, v]) =>
      k + "=" + (k === "start_track" ? Number(v) : Boolean(v))).join("&");
    const { searchParams } = new globalThis.URL("https://w.soundcloud.com/player/?url=" + resource + "&" + query);
    expect(searchParams.get("url")).toBe(url);
    expect(searchParams.getAll("color")).toEqual(["#00a99d"]);
    expect(searchParams.get("start_track")).toBe("2");
    expect(searchParams.get("auto_play")).toBe("false");
  });

  it("reports readiness once per current load and ignores obsolete callbacks", async () => {
    const ready = vi.fn();
    const generic = vi.fn();
    const callback = vi.fn();
    const ref = createRef<SCWidgetRef>();
    const { rerender, unmount } = render(<SCWidget ref={ref} url={URL} onReady={ready} />);
    await flush();
    const raw = lastWidget();
    raw.emit("ready");
    rerender(<SCWidget ref={ref} url={URL + "-2"} onReady={ready} onEvent={{ ready: generic }} />);
    await flush();
    const complete = (i: number) => raw.widget.load.mock.calls[i][1].callback();
    complete(0);
    complete(0);
    expect(ready).toHaveBeenCalledTimes(2);
    ref.current!.load(URL + "-3", { callback });
    ref.current!.load(URL + "-4", { callback });
    complete(1);
    complete(2);
    expect(ready).toHaveBeenCalledTimes(3);
    expect(generic).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenCalledTimes(1);
    ref.current!.load(URL + "-5", { callback });
    unmount();
    complete(3);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

it("does not deliver the initial READY after a newer load starts", async () => {
  const onReady = vi.fn();
  const ref = createRef<SCWidgetRef>();
  render(<SCWidget ref={ref} url={URL} onReady={onReady} />);
  await flush();
  const mock = lastWidget();
  ref.current!.load(URL + "-new");
  mock.emit("ready");
  expect(onReady).not.toHaveBeenCalled();
  mock.widget.load.mock.calls[0][1].callback();
  expect(onReady).toHaveBeenCalledTimes(1);
});
