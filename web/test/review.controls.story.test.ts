import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { init, ReviewModel as Model, makeUpdate, snapshotOf } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { AUDIO_RATES, PLAYBACK_RATES } from "../src/reviewPlayback.ts";
import { argsOf, audioContext, commandNames, DURATION, ownCommandNames, plainContext, stateAt } from "./reviewHarness.ts";

const audioUpdate = makeUpdate(audioContext);
const plainUpdate = makeUpdate(plainContext);

const seekTo = (value: number) => Message.ChangedSeekValue({ value });
const volumeTo = (value: number) => Message.ChangedVolumeValue({ value });
const selectRate = (rates: readonly number[], index: number) => Message.SelectedRate({ rate: rates[index]! });

const run = (update: ReturnType<typeof makeUpdate>, start: ReturnType<typeof stateAt>, ...messages: Message[]) => {
  let model = start;
  return messages.map((message) => {
    const result = update(model, message);
    model = result.model;
    return result;
  });
};

describe("見返しの Model: 操作の行の状態", () => {
  it("最初は字幕も右の列も出していて（右の列の出し入れは表示面の見る状態が持つ）、スライダーを押していない", () => {
    const m = init(audioContext);
    expect(m.captionsHidden).toBe(false);
    expect(m.mapSurface.viewing.sideHidden).not.toBe(true);
    expect(m.isPressingSlider).toBe(false);
    expect(Option.isNone(m.maybeSeekPointer)).toBe(true);
    expect(Schema.is(Model)(m)).toBe(true);
  });

  it("どの Message のあとも、Model は本物の Schema を通る", () => {
    const messages: Message[] = [
      seekTo(0),
      seekTo(40),
      volumeTo(0.95),
      Message.ClickedMute(),
      Message.RequestedOpenRateMenu(),
      selectRate(AUDIO_RATES, 3),
      Message.ToggledCaptions({ isOpen: false }),
      Message.ToggledSide({ isOpen: false }),
      Message.MovedSeekPointer({ fraction: 0.5 }),
      Message.LeftSeekPointer(),
      Message.PressedSliderPointer(),
      Message.ReleasedSliderPointer(),
      Message.CancelledSliderPointer(),
      Message.CompletedReleaseFocus(),
      Message.CompletedReleaseFocusAfterMenuClose(),
    ];
    for (const result of run(audioUpdate, stateAt(audioContext, 200), ...messages)) expect(Schema.is(Model)(result.model)).toBe(true);
  });
});

describe("シーク: ChangedSeekValue で時刻が動く", () => {
  it("0 へ動く。録音なしは Command を返さない", () => {
    const result = plainUpdate(stateAt(plainContext, 100), seekTo(0));
    expect(result.model.playback.time).toBe(0);
    expect(commandNames(result.commands)).toEqual([]);
  });

  it("会議の長さ（200）へ動く", () => {
    const result = plainUpdate(stateAt(plainContext, 0), seekTo(DURATION));
    expect(result.model.playback.time).toBe(DURATION);
  });

  it("録音つきは、動いた先を <audio> の currentTime に書く（SeekAudio だけ）", () => {
    const home = audioUpdate(stateAt(audioContext, 100), seekTo(0));
    expect(home.model.playback.time).toBe(0);
    expect(commandNames(home.commands)).toEqual(["SeekAudio"]);
    expect(argsOf(home.commands, "SeekAudio")).toEqual([{ time: 0 }]);
    const end = audioUpdate(stateAt(audioContext, 100), seekTo(DURATION));
    expect(argsOf(end.commands, "SeekAudio")).toEqual([{ time: DURATION }]);
  });

  it("再生中のシークでも、再生・速さ・ミュート・音量は変わらない", () => {
    const start = stateAt(audioContext, 100, { playing: true, rate: 1.5, muted: true, volume: 0.4 });
    const result = audioUpdate(start, seekTo(0));
    expect(result.model.playback).toEqual({ time: 0, playing: true, rate: 1.5, muted: true, volume: 0.4 });
  });

  it("同じ時刻への移動では SeekAudio を出さない", () => {
    const start = stateAt(audioContext, DURATION);
    const result = audioUpdate(start, seekTo(DURATION));
    expect(result.model.playback).toEqual(start.playback);
    expect(commandNames(result.commands)).toEqual([]);
  });

  it("時刻が動くと、その時刻のマップ（Snapshot）が追従する", () => {
    const topics = (m: ReturnType<typeof stateAt>, context: typeof audioContext) => snapshotOf(context, m).nodes.filter((n) => n.kind === "議題").map((n) => n.text);
    const [toStart, toEnd] = run(plainUpdate, stateAt(plainContext, 100), seekTo(0), seekTo(DURATION));
    expect(topics(toStart!.model, plainContext)).toEqual([]);
    expect(topics(toEnd!.model, plainContext)).toEqual(["A", "B"]);
  });
});

describe("音量: ChangedVolumeValue とミュートのボタン", () => {
  it("音量を下げると <audio> に設定を書く", () => {
    const result = audioUpdate(stateAt(audioContext, 100), volumeTo(0.95));
    expect(result.model.playback.volume).toBe(0.95);
    expect(result.model.playback.muted).toBe(false);
    expect(commandNames(result.commands)).toEqual(["WriteAudioSettings"]);
    expect(argsOf(result.commands, "WriteAudioSettings")).toEqual([{ rate: 1, muted: false, volume: 0.95 }]);
  });

  it("0 と 1 になる", () => {
    expect(audioUpdate(stateAt(audioContext, 100, { volume: 0.4 }), volumeTo(0)).model.playback.volume).toBe(0);
    expect(audioUpdate(stateAt(audioContext, 100, { volume: 0.4 }), volumeTo(1)).model.playback.volume).toBe(1);
  });

  it("ミュート中に音量を上げるとミュートが外れ、0.05 になる", () => {
    const start = stateAt(audioContext, 100, { muted: true, volume: 0.4 });
    const result = audioUpdate(start, volumeTo(0.05));
    expect(result.model.playback).toMatchObject({ muted: false, volume: 0.05 });
    expect(argsOf(result.commands, "WriteAudioSettings")).toEqual([{ rate: 1, muted: false, volume: 0.05 }]);
  });

  it("音量を動かしても、時刻・再生・速さは変わらない", () => {
    const start = stateAt(audioContext, 100, { playing: true, rate: 1.5 });
    const result = audioUpdate(start, volumeTo(0));
    expect(result.model.playback).toEqual({ ...start.playback, volume: 0 });
  });

  it("ミュートのボタンで、ミュートを入れる／外す。外すと、ミュート前の音量に戻る", () => {
    const [muted, unmuted] = run(audioUpdate, stateAt(audioContext, 100, { volume: 0.4 }), Message.ClickedMute(), Message.ClickedMute());
    expect(muted!.model.playback).toMatchObject({ muted: true, volume: 0.4 });
    expect(argsOf(muted!.commands, "WriteAudioSettings")).toEqual([{ rate: 1, muted: true, volume: 0.4 }]);
    expect(unmuted!.model.playback).toMatchObject({ muted: false, volume: 0.4 });
    expect(argsOf(unmuted!.commands, "WriteAudioSettings")).toEqual([{ rate: 1, muted: false, volume: 0.4 }]);
  });

  it("ミュートのボタンを押すと、フォーカスも外す（ReleaseFocus）", () => {
    const result = audioUpdate(stateAt(audioContext, 100), Message.ClickedMute());
    expect(commandNames(result.commands)).toEqual(["ReleaseFocus", "WriteAudioSettings"]);
  });
});

describe("速さ: SelectedRate だけで速さが変わる", () => {
  it("録音つきは、選んだ項目の位置の速さ（AUDIO_RATES[4] = 1.5）になり、<audio> に書き、フォーカスを外す", () => {
    const result = audioUpdate(stateAt(audioContext, 100), selectRate(AUDIO_RATES, 4));
    expect(result.model.playback.rate).toBe(1.5);
    expect(ownCommandNames(result.commands)).toEqual(["ReleaseFocusAfterMenuClose", "WriteAudioSettings"]);
    expect(argsOf(result.commands, "WriteAudioSettings")).toEqual([{ rate: 1.5, muted: false, volume: 1 }]);
  });

  it("録音なしは、PLAYBACK_RATES[2] = 60 になる。<audio> には書かず、フォーカスは外す", () => {
    const result = plainUpdate(stateAt(plainContext, 100), selectRate(PLAYBACK_RATES, 2));
    expect(result.model.playback.rate).toBe(60);
    expect(ownCommandNames(result.commands)).toEqual(["ReleaseFocusAfterMenuClose"]);
  });

  it("速さを替えても、時刻・再生・ミュート・音量は変わらない", () => {
    const start = stateAt(audioContext, 100, { playing: true, muted: true, volume: 0.4 });
    const result = audioUpdate(start, selectRate(AUDIO_RATES, 0));
    expect(result.model.playback).toEqual({ ...start.playback, rate: 0.5 });
  });

  it("選ぶ前に Menu を開いただけでは、速さは変わらない", () => {
    const start = stateAt(audioContext, 100);
    const result = audioUpdate(start, Message.RequestedOpenRateMenu());
    expect(result.model.playback).toEqual(start.playback);
    expect(result.model.rateMenuOpen).toBe(true);
    expect(ownCommandNames(result.commands)).toEqual([]);
  });
});

describe("押して離したらフォーカスを外す", () => {
  it("スライダーを押して（PressedSliderPointer）離す（ReleasedSliderPointer）と ReleaseFocus を返す。離したあとの 2 回目は返さない", () => {
    const [pressed, released, again] = run(audioUpdate, stateAt(audioContext, 100), Message.PressedSliderPointer(), Message.ReleasedSliderPointer(), Message.ReleasedSliderPointer());
    expect(commandNames(pressed!.commands)).toEqual([]);
    expect(commandNames(released!.commands)).toEqual(["ReleaseFocus"]);
    expect(commandNames(again!.commands)).toEqual([]);
  });

  it("押していないところで離しても（ほかの場所のクリックの pointerup）、フォーカスは外さない", () => {
    const result = audioUpdate(stateAt(audioContext, 100), Message.ReleasedSliderPointer());
    expect(commandNames(result.commands)).toEqual([]);
  });

  it("引いている途中の pointercancel（CancelledSliderPointer）で isPressingSlider が false に戻り、フォーカスを外す", () => {
    const start = stateAt(audioContext, 100);
    const [pressedSlider, moved, cancelled] = run(
      audioUpdate,
      start,
      Message.PressedSliderPointer(),
      seekTo(60),
      Message.CancelledSliderPointer(),
    );
    expect(pressedSlider!.model.isPressingSlider).toBe(true);
    expect(commandNames(cancelled!.commands)).toEqual(["ReleaseFocus"]);
    expect(cancelled!.model.isPressingSlider).toBe(false);
    expect(cancelled!.model.playback.time).toBe(moved!.model.playback.time);
  });

  it("押していないところで pointercancel が届いても、何も変えず Command も出さない", () => {
    const start = stateAt(audioContext, 100);
    const result = audioUpdate(start, Message.CancelledSliderPointer());
    expect(result.model).toEqual(start);
    expect(commandNames(result.commands)).toEqual([]);
  });

  it("ReleaseFocus の結果（CompletedReleaseFocus）は Model を変えず、Command も出さない", () => {
    const start = stateAt(audioContext, 100);
    const result = audioUpdate(start, Message.CompletedReleaseFocus());
    expect(result.model).toEqual(start);
    expect(commandNames(result.commands)).toEqual([]);
  });

  it("字幕のボタン（ToggledCaptions）を押すと、隠す／出すが替わり、フォーカスを外す", () => {
    const [hidden, shown] = run(plainUpdate, stateAt(plainContext, 100), Message.ToggledCaptions({ isOpen: false }), Message.ToggledCaptions({ isOpen: true }));
    expect(hidden!.model.captionsHidden).toBe(true);
    expect(commandNames(hidden!.commands)).toEqual(["ReleaseFocus"]);
    expect(shown!.model.captionsHidden).toBe(false);
    expect(commandNames(shown!.commands)).toEqual(["ReleaseFocus"]);
  });

  it("右の列のボタン（ToggledSide）を押すと、隠す／出すが替わり、フォーカスを外す。字幕には触らない", () => {
    const [hidden, shown] = run(plainUpdate, stateAt(plainContext, 100), Message.ToggledSide({ isOpen: false }), Message.ToggledSide({ isOpen: true }));
    expect(hidden!.model.mapSurface.viewing.sideHidden).toBe(true);
    expect(hidden!.model.captionsHidden).toBe(false);
    expect(commandNames(hidden!.commands)).toEqual(["ReleaseFocus"]);
    expect(shown!.model.mapSurface.viewing.sideHidden).not.toBe(true);
    expect(commandNames(shown!.commands)).toEqual(["ReleaseFocus"]);
  });
});

describe("章名と時刻のプレビュー: ポインタの位置は再生の状態に触れない", () => {
  it("MovedSeekPointer / LeftSeekPointer は playback を変えず、Command も出さない", () => {
    const start = stateAt(audioContext, 100, { playing: true });
    const [moved, left] = run(audioUpdate, start, Message.MovedSeekPointer({ fraction: 0.75 }), Message.LeftSeekPointer());
    for (const result of [moved!, left!]) {
      expect(result.model.playback).toEqual(start.playback);
      expect(commandNames(result.commands)).toEqual([]);
    }
  });
});
