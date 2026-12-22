/** Parent account API on the hosted server. */

export type SubscriptionInfo = {
  active: boolean;
  expiresAt: number | null;
  productId: string | null;
};

export type AccountFamily = {
  id: string;
  inviteCode: string;
  speedLimitKmh: number;
  speedLimitMph?: number;
};

export type AccountInfo = {
  user: { id: string; email: string };
  family: AccountFamily;
  subscription: SubscriptionInfo;
};

export type AuthResult = AccountInfo & { token: string };

export class AccountError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AccountError';
    this.status = status;
  }
}

const REQUEST_TIMEOUT_MS = 10000;

async function request<T>(
  serverUrl: string,
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(serverUrl + path, {
        method: options.method ?? 'GET',
        headers: {
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch {
      throw new AccountError(
        "Can't reach the server. Check your internet connection and try again.",
        0,
      );
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message =
        data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : 'Something went wrong. Try again.';
      throw new AccountError(message, response.status);
    }
    return data as T;
  } finally {
    clearTimeout(timeout);
  }
}

export type CaptchaConfig = { required: boolean; siteKey: string };

export function getCaptchaConfig(serverUrl: string): Promise<CaptchaConfig> {
  return request<{ captcha: CaptchaConfig }>(serverUrl, '/api/config').then((data) => data.captcha);
}

export function signUp(
  serverUrl: string,
  email: string,
  password: string,
  captchaToken: string,
): Promise<AuthResult> {
  return request<AuthResult>(serverUrl, '/api/auth/signup', {
    method: 'POST',
    body: { email, password, captchaToken },
  });
}

export function logIn(serverUrl: string, email: string, password: string): Promise<AuthResult> {
  return request<AuthResult>(serverUrl, '/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
}

export function fetchMe(serverUrl: string, token: string): Promise<AccountInfo> {
  return request<AccountInfo>(serverUrl, '/api/me', { token });
}

export function logOut(serverUrl: string, token: string): Promise<{ ok: true }> {
  return request<{ ok: true }>(serverUrl, '/api/auth/logout', { method: 'POST', token });
}

/** Changes the password of the logged-in parent account. */
export function changePassword(
  serverUrl: string,
  token: string,
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: true }> {
  return request<{ ok: true }>(serverUrl, '/api/account/password', {
    method: 'POST',
    token,
    body: { currentPassword, newPassword },
  });
}

/** Permanently deletes the parent account and all family data on the server. */
export function deleteAccount(serverUrl: string, token: string): Promise<{ ok: true }> {
  return request<{ ok: true }>(serverUrl, '/api/account/delete', { method: 'POST', token });
}

/** Saves the push address of this phone so the server can send speed alerts. */
export function registerPushToken(
  serverUrl: string,
  token: string,
  pushToken: string,
  platform: string,
): Promise<{ ok: true }> {
  return request<{ ok: true }>(serverUrl, '/api/push/register', {
    method: 'POST',
    token,
    body: { token: pushToken, platform },
  });
}

export function unregisterPushToken(
  serverUrl: string,
  token: string,
  pushToken: string,
): Promise<{ ok: true }> {
  return request<{ ok: true }>(serverUrl, '/api/push/unregister', {
    method: 'POST',
    token,
    body: { token: pushToken },
  });
}

/** One-time code so the in-app map view can log in without a password prompt. */
export function createWebCode(
  serverUrl: string,
  token: string,
): Promise<{ code: string; expiresInSeconds: number }> {
  return request<{ code: string; expiresInSeconds: number }>(serverUrl, '/api/auth/web-code', {
    method: 'POST',
    token,
  });
}
