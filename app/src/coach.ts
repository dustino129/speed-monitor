import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Speech from 'expo-speech';

/**
 * The Speed Coach: a friendly voice on the kid's phone.
 * It speaks up when the kid stays over the speed limit, and gets firmer
 * each time. After a calm stretch, it forgets the old warnings.
 */

export const COACH_KEY = 'speed-monitor:coach';

const OVER_LIMIT_GRACE_MS = 2500; // stay over the limit this long before speaking
const WARNING_COOLDOWN_MS = 18000; // wait this long between two lines
const CALM_RESET_MS = 30000; // under the limit this long, the warnings reset
const HYSTERESIS_KMH = 3; // must be this far under the limit to count as calm

export const COACH_LINES = [
  'Ding ding! Watch your speed.',
  'Ding ding! Still too fast. Ease off the gas.',
  "Last warning. Next time I'm gonna have to snitch.",
  "That's it. I'm snitching!",
];

export type CoachState = {
  warnings: number;
  overSince: number;
  underSince: number;
  lastWarnAt: number;
  lastLine: string;
  lastLineAt: number;
};

export type CoachUpdate = { line: string; at: number };

const EMPTY: CoachState = {
  warnings: 0,
  overSince: 0,
  underSince: 0,
  lastWarnAt: 0,
  lastLine: '',
  lastLineAt: 0,
};

// One queue so the screen and the background task never change the state together.
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

async function loadState(): Promise<CoachState> {
  try {
    const raw = await AsyncStorage.getItem(COACH_KEY);
    if (!raw) return { ...EMPTY };
    const saved = JSON.parse(raw) as Partial<CoachState>;
    return {
      warnings: Number(saved.warnings) || 0,
      overSince: Number(saved.overSince) || 0,
      underSince: Number(saved.underSince) || 0,
      lastWarnAt: Number(saved.lastWarnAt) || 0,
      lastLine: typeof saved.lastLine === 'string' ? saved.lastLine : '',
      lastLineAt: Number(saved.lastLineAt) || 0,
    };
  } catch {
    return { ...EMPTY };
  }
}

function speakLine(line: string) {
  try {
    Speech.stop();
    Speech.speak(line, { language: 'en-US', rate: 1.0, pitch: 1.05 });
  } catch {
    // No voice on this phone. The red screen still warns the kid.
  }
}

/**
 * Feed one speed reading to the coach. It speaks when it is time for a new line.
 * Returns the latest line so the kid's screen can show it too.
 */
export function coachOnReading(speedKmh: number, limitKmh: number): Promise<CoachUpdate> {
  return enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    const over = speedKmh > limitKmh;

    if (over) {
      state.underSince = 0;
      if (!state.overSince) state.overSince = now;
    } else {
      state.overSince = 0;
      if (speedKmh <= limitKmh - HYSTERESIS_KMH) {
        if (!state.underSince) state.underSince = now;
        if (now - state.underSince >= CALM_RESET_MS) state.warnings = 0;
      } else {
        state.underSince = 0;
      }
    }

    const ready =
      over &&
      now - state.overSince >= OVER_LIMIT_GRACE_MS &&
      now - state.lastWarnAt >= WARNING_COOLDOWN_MS;

    if (ready) {
      const index = Math.min(state.warnings, COACH_LINES.length - 1);
      const line = COACH_LINES[index];
      state.warnings += 1;
      state.lastWarnAt = now;
      state.lastLine = line;
      state.lastLineAt = now;
      speakLine(line);
    }

    await AsyncStorage.setItem(COACH_KEY, JSON.stringify(state)).catch(() => {});
    return { line: state.lastLine, at: state.lastLineAt };
  });
}

/** Stop the voice and start fresh. Call this when the trip ends. */
export function resetCoach(): Promise<void> {
  return enqueue(async () => {
    try {
      Speech.stop();
    } catch {
      // Nothing to stop.
    }
    await AsyncStorage.removeItem(COACH_KEY).catch(() => {});
  });
}
