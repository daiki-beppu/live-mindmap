import { getEventListeners } from "node:events";
import { Effect, Fiber, Option, Stream } from "effect";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "@effect/vitest";
import { PauseAudio, PlayAudio, REVIEW_AUDIO_ID, SeekAudio, WriteAudioSettings } from "../src/app/review/command.ts";
import { makeContext } from "../src/app/review/context.ts";
import { init } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { ObserveAudio } from "../src/app/review/mount.ts";
import { makeSubscriptions } from "../src/app/review/subscription.ts";
import { initialPlayback } from "../src/reviewPlayback.ts";

class FakeAudio extends EventTarget {
  paused = true;
  currentTime = 0;
  muted = false;
  volume = 1;
  playbackRate = 5;
  defaultPlaybackRate = 5;
  preservesPitch = false;
  playImpl: () => Promise<void> = () => Promise.resolve();
  pauseCalls = 0;
  play() { return this.playImpl(); }
  pause() { this.pauseCalls += 1; }
}

let audio: FakeAudio | null;
beforeEach(({ onTestFinished }) => {
  // onTestFinished は登録の逆順。Fiber の解放が終わるまで rAF のスタブを残す。
  onTestFinished(() => { vi.unstubAllGlobals(); });
  audio = new FakeAudio();
  vi.stubGlobal("document", { getElementById: (id: string) => (id === REVIEW_AUDIO_ID ? audio : null) });
});

const effectOf = (command: unknown) => (command as { effect: Effect.Effect<unknown> }).effect;

describe("Command が <audio> に書く中身", () => {
  it.live("PlayAudio は play() を呼び、成功なら SucceededPlayAudio", () => Effect.gen(function*() {
    const play = vi.fn(() => Promise.resolve());
    audio!.playImpl = play;
    expect(yield* effectOf(PlayAudio.make())).toEqual(Message.SucceededPlayAudio());
    expect(play).toHaveBeenCalledOnce();
  }));
  it.live("PlayAudio の AbortError は isAborted:true、それ以外の失敗は false", () => Effect.gen(function*() {
    audio!.playImpl = () => Promise.reject(new DOMException("interrupted", "AbortError"));
    expect(yield* effectOf(PlayAudio.make())).toEqual(Message.FailedPlayAudio({ isAborted: true }));
    audio!.playImpl = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
    expect(yield* effectOf(PlayAudio.make())).toEqual(Message.FailedPlayAudio({ isAborted: false }));
  }));
  it.live("PlayAudio は <audio> が無いとき isAborted:false の失敗を返す", () => Effect.gen(function*() {
    audio = null;
    expect(yield* effectOf(PlayAudio.make())).toEqual(Message.FailedPlayAudio({ isAborted: false }));
  }));
  it.live("PauseAudio は pause() を呼ぶ。<audio> が無くても完了する", () => Effect.gen(function*() {
    expect(yield* effectOf(PauseAudio.make())).toEqual(Message.CompletedPauseAudio());
    expect(audio!.pauseCalls).toBe(1);
    audio = null;
    expect(yield* effectOf(PauseAudio.make())).toEqual(Message.CompletedPauseAudio());
  }));
  it.live("SeekAudio は currentTime に書く。<audio> が無くても完了する", () => Effect.gen(function*() {
    expect(yield* effectOf(SeekAudio.make({ time: 12.5 }))).toEqual(Message.CompletedSeekAudio());
    expect(audio!.currentTime).toBe(12.5);
    audio = null;
    expect(yield* effectOf(SeekAudio.make({ time: 1 }))).toEqual(Message.CompletedSeekAudio());
  }));
  it.live("WriteAudioSettings は preservesPitch・defaultPlaybackRate・playbackRate・muted・volume を書く", () => Effect.gen(function*() {
    expect(yield* effectOf(WriteAudioSettings.make({ rate: 1.5, muted: true, volume: 0.25 }))).toEqual(Message.CompletedWriteAudioSettings());
    expect(audio).toMatchObject({ preservesPitch: true, defaultPlaybackRate: 1.5, playbackRate: 1.5, muted: true, volume: 0.25 });
  }));
});

describe("ObserveAudio（Mount）の中身", () => {
  const frames: Array<() => void> = [];
  const cancelled: number[] = [];
  beforeEach(() => {
    frames.length = 0;
    cancelled.length = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => (frames.push(cb), frames.length));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { cancelled.push(id); });
  });

  const flush = Effect.yieldNow;

  const observe = Effect.fnUntraced(function* () {
    const got: Array<{ _tag: string; time?: number }> = [];
    const runMount = (ObserveAudio() as unknown as { run: (node: unknown, args: unknown, changes: unknown, send: (m: { _tag: string; time?: number }) => Effect.Effect<void>) => Effect.Effect<void> }).run;
    const fiber = yield* Effect.forkChild(runMount(audio, {}, Stream.empty, (m) => Effect.sync(() => { got.push(m); })));
    yield* flush;
    return { got, close: Fiber.interrupt(fiber) };
  });

  it.live("timeupdate で currentTime を UpdatedAudioTime にする", () => Effect.gen(function*() {
    const { got } = yield* observe();
    audio!.currentTime = 7;
    audio!.dispatchEvent(new Event("timeupdate"));
    yield* flush;
    expect(got).toEqual([Message.UpdatedAudioTime({ time: 7 })]);
  }));
  it.live("play で毎フレームの読み取りを始め、pause で止める", () => Effect.gen(function*() {
    const { got } = yield* observe();
    expect(frames).toHaveLength(0);
    audio!.dispatchEvent(new Event("play"));
    expect(frames).toHaveLength(1);
    audio!.currentTime = 3;
    frames[0]!();
    yield* flush;
    expect(got).toEqual([Message.UpdatedAudioTime({ time: 3 })]);
    expect(frames).toHaveLength(2);
    audio!.dispatchEvent(new Event("pause"));
    expect(cancelled).toEqual([2]);
  }));
  it.live("ended は読み取りを止め、EndedAudio を出す", () => Effect.gen(function*() {
    const { got } = yield* observe();
    audio!.dispatchEvent(new Event("play"));
    audio!.dispatchEvent(new Event("ended"));
    expect(cancelled).toEqual([1]);
    yield* flush;
    expect(got).toEqual([Message.EndedAudio()]);
  }));
  it.live("すでに鳴っている要素なら、最初から毎フレームの読み取りを始める", () => Effect.gen(function*() {
    onTestFinished(() => { expect(cancelled).toEqual([1]); });
    audio!.paused = false;
    yield* observe();
    expect(frames).toHaveLength(1);
  }));
  it.live("release でリスナーと rAF を外す", () => Effect.gen(function*() {
    const { got, close } = yield* observe();
    audio!.dispatchEvent(new Event("play"));
    yield* close;
    for (const type of ["timeupdate", "play", "playing", "pause", "ended"]) {
      expect(getEventListeners(audio!, type), type).toHaveLength(0);
    }
    expect(cancelled).toEqual([1]);
    audio!.dispatchEvent(new Event("timeupdate"));
    audio!.dispatchEvent(new Event("ended"));
    yield* flush;
    expect(got).toEqual([]);
  }));
});

describe("makeSubscriptions の時計は再生中かつ録音なしのときだけ開く", () => {
  const events = [{ at: "a", type: "start", title: "定例" }];
  const model = (context: ReturnType<typeof makeContext>, playing: boolean) => {
    const start = init(context);
    return { ...start, playback: { ...initialPlayback(30), playing } };
  };
  const isActive = (context: ReturnType<typeof makeContext>, playing: boolean) => {
    const plain = makeContext(events);
    const subs = makeSubscriptions(context)(model(plain, playing)).filter((s): s is Exclude<typeof s, false> => Boolean(s));
    return subs.some((s) => s.name === "effect/ui/html/animationFrame");
  };
  it("録音なしで再生中なら開く", () => expect(isActive(makeContext(events), true)).toBe(true));
  it("録音なしでも止まっていれば閉じる", () => expect(isActive(makeContext(events), false)).toBe(false));
  it("録音つきなら再生中でも閉じる（時刻は <audio> から受ける）", () => expect(isActive(makeContext(events, { maybeAudioUrl: Option.some("blob:a") }), true)).toBe(false));
});
