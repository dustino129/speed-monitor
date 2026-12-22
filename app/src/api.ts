export type LocationPayload = {
  driverId: string;
  name: string;
  lat: number;
  lng: number;
  speedKmh: number;
  heading: number | null;
  accuracy: number | null;
};

export type LocationResult = {
  ok: true;
  speedLimitKmh: number;
  speedLimitMph?: number;
  toleranceMph?: number;
  alertLimitKmh?: number;
  alertLimitMph?: number;
  overLimit: boolean;
};

export type JoinPayload = { driverId: string; name: string; code: string };

export type JoinResult = {
  ok: true;
  token: string;
  speedLimitKmh: number;
  toleranceMph?: number;
  alertLimitKmh?: number;
};

const REQUEST_TIMEOUT_MS = 8000;
const NETWORK_ERROR = "Can't reach the server. Check the internet connection and try again.";

async function postJson<T>(url: string, payload: unknown, token?: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch {
      throw new Error(NETWORK_ERROR);
    }
    if (!response.ok) {
      let message = `Server replied with error ${response.status}.`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === 'string') message = body.error;
      } catch {
        // Keep the default message.
      }
      throw new Error(message);
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

/** Register this phone with a family code. Returns a driver token for later uploads. */
export function joinFamily(serverUrl: string, payload: JoinPayload): Promise<JoinResult> {
  return postJson<JoinResult>(`${serverUrl}/api/drivers/join`, payload);
}

export function sendLocation(
  serverUrl: string,
  payload: LocationPayload,
  driverToken: string,
): Promise<LocationResult> {
  return postJson<LocationResult>(`${serverUrl}/api/location`, payload, driverToken);
}

export function endTripOnServer(
  serverUrl: string,
  driverId: string,
  driverToken: string,
): Promise<{ ok: true }> {
  return postJson<{ ok: true }>(`${serverUrl}/api/trip/stop`, { driverId }, driverToken);
}
