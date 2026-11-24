import type { ConnectOutcome, RetryState } from "./terminalSession";

/** 시도 사이 간격(초). 끝까지 가면 마지막 값으로 계속한다. */
const DELAYS = [1, 2, 4, 8, 15, 30];
/** 끊긴 뒤 이만큼 지나면 그만 시도한다. */
const GIVE_UP_MS = 5 * 60 * 1000;

/** 한 번 시도한 결과. `stop`: 사용자가 해야 할 일이 있어(잠금 해제, 인증 코드 등) 더 시도하지 않는다. */
export type AttemptOutcome = ConnectOutcome | { ok: false; stop: string };

interface Callbacks {
  /** 한 번 다시 접속해 본다. */
  attempt: () => Promise<AttemptOutcome>;
  /** 진행 상황이 바뀌었다. `null`이면 끝났다 (연결됨, 취소, 그만둠). 그만뒀으면 `error`가 그 이유. */
  report: (retry: RetryState | null, error?: string) => void;
}

/**
 * 끊긴 창 하나를 간격을 늘려 가며 다시 연결한다 (1, 2, 4, 8, 15초, 그 뒤로 30초마다, 약 5분 동안).
 * 서버까지 가지 못한 실패만 다시 시도하고, 인증 실패처럼 다시 해도 같은 실패는 바로 그만둔다.
 * 네트워크가 돌아왔다고 알려 오면(`online`) 기다리지 않고 바로 시도한다.
 */
export class AutoReconnect {
  private attempts = 0;
  private readonly startedAt = Date.now();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private trying = false;
  private stopped = false;
  private lastError: string | null = null;
  private readonly onOnline = () => {
    if (this.timer) this.now();
  };

  constructor(private readonly callbacks: Callbacks) {
    window.addEventListener("online", this.onOnline);
    this.schedule();
  }

  get running() {
    return !this.stopped;
  }

  /** 기다리지 않고 바로 시도한다. */
  now() {
    if (this.stopped || this.trying) return;
    this.clearTimer();
    void this.run();
  }

  /** 그만둔다. 진행 상황을 지운다 (끊긴 채로 둔다). */
  cancel() {
    if (this.stopped) return;
    this.finish();
    this.callbacks.report(null);
  }

  /** 알리지 않고 그만둔다 (창을 닫았거나 사용자가 직접 다시 연결할 때). */
  dispose() {
    this.finish();
  }

  private finish() {
    this.stopped = true;
    this.clearTimer();
    window.removeEventListener("online", this.onOnline);
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    const delay = DELAYS[Math.min(this.attempts, DELAYS.length - 1)] * 1000;
    const at = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
    this.callbacks.report({ attempt: this.attempts + 1, at, lastError: this.lastError });
  }

  private async run() {
    this.trying = true;
    this.attempts++;
    this.callbacks.report({ attempt: this.attempts, at: null, lastError: this.lastError });
    let outcome: AttemptOutcome;
    try {
      outcome = await this.callbacks.attempt();
    } catch (e) {
      outcome = { ok: false, error: String(e), retryable: false };
    }
    this.trying = false;
    if (this.stopped) return;
    if (outcome.ok) {
      this.finish();
      this.callbacks.report(null);
    } else if ("stop" in outcome) {
      this.finish();
      this.callbacks.report(null, outcome.stop);
    } else if (!outcome.retryable) {
      this.finish();
      this.callbacks.report(null, outcome.error);
    } else if (Date.now() - this.startedAt >= GIVE_UP_MS) {
      this.finish();
      this.callbacks.report(null, outcome.error);
    } else {
      this.lastError = outcome.error;
      this.schedule();
    }
  }
}
