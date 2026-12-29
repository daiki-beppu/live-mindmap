import { Effect, Exit, Layer, Option, Ref, Scope } from "effect";
import { DiffUpdater, type DiffInput, type DiffResult, type MeetingMap, type SessionUsage } from "./core/index.ts";
import { QUERY_RENEW_CALLS } from "./queryRenew.ts";
import { buildDiffTurnPrompt } from "./structuredTextPrompt.ts";
import type { UpdaterUnavailable } from "./updaterUnavailable.ts";

export type PersistentCliProcess = {
  readonly scope: Scope.Closeable;
  readonly isExited: Effect.Effect<boolean>;
  readonly hasCriteria?: boolean;
  readonly usage?: SessionUsage;
  readonly calls: number;
  readonly sent?: MeetingMap;
};

type PersistentCliOptions<P extends PersistentCliProcess, E> = {
  readonly handoff: Ref.Ref<Option.Option<P>>;
  readonly acquire: (scope: Scope.Scope) => Effect.Effect<P, UpdaterUnavailable>;
  readonly acquireError: (error: UpdaterUnavailable) => E;
  readonly renewEveryCall?: boolean;
  readonly run: (args: {
    readonly proc: P;
    readonly input: DiffInput;
    readonly prompt: string;
    readonly updateProcess: (next: (prev: P) => P) => Effect.Effect<void>;
  }) => Effect.Effect<DiffResult, E>;
};

type PersistentCliState<E> = {
  readonly update: (input: DiffInput) => Effect.Effect<DiffResult, E>;
  readonly closed: Ref.Ref<boolean>;
};

export const makePersistentCliUpdate = Effect.fnUntraced(function* <P extends PersistentCliProcess, E>(
  options: PersistentCliOptions<P, E>,
): Effect.fn.Return<PersistentCliState<E>, never, Scope.Scope> {
  const layerScope = yield* Scope.Scope;
  const closed = yield* Ref.make(false);
  const current = yield* Ref.make(Option.none<P>());

  yield* Effect.uninterruptible(Effect.gen(function* () {
    const initial = yield* Ref.getAndSet(options.handoff, Option.none());
    yield* Ref.set(current, initial);
    yield* Effect.addFinalizer(() =>
      Ref.set(closed, true).pipe(
        Effect.andThen(Ref.getAndSet(current, Option.none())),
        Effect.flatMap(Option.match({
          onNone: () => Effect.void,
          onSome: (proc) => Scope.close(proc.scope, Exit.void),
        })),
      ),
    );
  }));

  const replaceIfSame = (target: Scope.Closeable, next: (prev: P) => Option.Option<P>) =>
    Ref.update(current, (state) => (Option.isSome(state) && state.value.scope === target ? next(state.value) : state));

  const closeAndClear = (proc: P) =>
    replaceIfSame(proc.scope, () => Option.none()).pipe(
      Effect.andThen(Scope.close(proc.scope, Exit.void)),
    );

  const shouldRenew = Effect.fnUntraced(function* (proc: P, hasCriteria: boolean, usage: SessionUsage) {
    if (options.renewEveryCall === true && proc.sent !== undefined) return true;
    if (proc.calls >= QUERY_RENEW_CALLS) return true;
    if (proc.sent !== undefined && (proc.hasCriteria !== hasCriteria || proc.usage !== usage)) return true;
    return yield* proc.isExited;
  });

  const ensureProcess = Effect.fnUntraced(function* (hasCriteria: boolean, usage: SessionUsage): Effect.fn.Return<P, E> {
    const existing = yield* Ref.get(current);
    if (Option.isSome(existing)) {
      if (!(yield* shouldRenew(existing.value, hasCriteria, usage))) return existing.value;
      yield* closeAndClear(existing.value);
    }
    const opened = yield* options.acquire(layerScope).pipe(Effect.mapError(options.acquireError));
    yield* Ref.set(current, Option.some(opened));
    return opened;
  });

  const update = Effect.fn("DiffUpdater.update")(function* (input: DiffInput): Effect.fn.Return<DiffResult, E> {
    if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
    const hasCriteria = Boolean(input.criteria?.length);
    const sessionUsage = input.usage ?? "meeting";
    const proc = yield* ensureProcess(hasCriteria, sessionUsage);
    const noteSent = replaceIfSame(proc.scope, (prev) => Option.some({
      ...prev,
      calls: prev.calls + 1,
      hasCriteria,
      usage: sessionUsage,
      sent: input.map,
    } as P));
    const updateProcess = (next: (prev: P) => P) => replaceIfSame(proc.scope, (prev) => Option.some(next(prev)));
    yield* noteSent;
    return yield* options.run({ proc, input, prompt: buildDiffTurnPrompt(input, proc.sent), updateProcess }).pipe(
      Effect.onExit((exit) => Exit.isSuccess(exit) ? Effect.void : closeAndClear(proc)),
    );
  });

  return { update, closed };
});

export const persistentCliLayer = <P extends PersistentCliProcess, E>(options: PersistentCliOptions<P, E> & {
  readonly service: (state: PersistentCliState<E>) => Effect.Effect<DiffUpdater["Service"], never, Scope.Scope>;
}): Layer.Layer<DiffUpdater> =>
  Layer.effect(
    DiffUpdater,
    Effect.gen(function* () {
      const state = yield* makePersistentCliUpdate(options);
      return yield* options.service(state);
    }),
  );

export const persistentCliLayerEffect = Effect.fnUntraced(function* <P extends PersistentCliProcess, E>(
  options: Omit<PersistentCliOptions<P, E>, "handoff"> & {
    readonly service: (state: PersistentCliState<E>) => Effect.Effect<DiffUpdater["Service"], never, Scope.Scope>;
  },
): Effect.fn.Return<Layer.Layer<DiffUpdater>, UpdaterUnavailable, Scope.Scope> {
  const sessionScope = yield* Scope.Scope;
  const prewarmed = yield* options.acquire(sessionScope);
  const handoff = yield* Ref.make(Option.some(prewarmed));
  return persistentCliLayer({
    handoff,
    acquire: options.acquire,
    acquireError: options.acquireError,
    ...(options.renewEveryCall === undefined ? {} : { renewEveryCall: options.renewEveryCall }),
    run: options.run,
    service: options.service,
  });
});
