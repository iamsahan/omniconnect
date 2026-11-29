// WhatsApp Embedded Signup via the Facebook JS SDK (FB.login with config_id, response_type 'code').

interface FacebookSdk {
  init(options: { appId: string; version: string; xfbml: boolean; cookie: boolean }): void;
  login(
    callback: (response: { authResponse?: { code?: string } | null; status?: string }) => void,
    options: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
  }
}

let sdkPromise: Promise<FacebookSdk> | null = null;

function loadSdk(appId: string, version: string): Promise<FacebookSdk> {
  sdkPromise ??= new Promise<FacebookSdk>((resolve, reject) => {
    if (window.FB) return resolve(window.FB);
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => (window.FB ? resolve(window.FB) : reject(new Error('Facebook SDK failed to initialise.')));
    script.onerror = () => reject(new Error('Could not load the Facebook SDK. Check ad blockers and try again.'));
    document.body.appendChild(script);
  }).then((fb) => {
    fb.init({ appId, version, xfbml: false, cookie: false });
    return fb;
  });
  sdkPromise.catch(() => (sdkPromise = null));
  return sdkPromise;
}

export interface EmbeddedSignupResult {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

// Resolves once both the auth code (FB.login callback) and the session info (postMessage) arrive.
export async function runEmbeddedSignup(config: { appId: string; configId: string; graphVersion: string }): Promise<EmbeddedSignupResult> {
  const fb = await loadSdk(config.appId, config.graphVersion);

  return new Promise<EmbeddedSignupResult>((resolve, reject) => {
    let code: string | null = null;
    let session: { wabaId: string; phoneNumberId: string } | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
    const finish = () => {
      if (code && session) {
        cleanup();
        resolve({ code, ...session });
      }
    };
    const fail = (message: string) => {
      cleanup();
      reject(new Error(message));
    };

    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(event.origin)) return;
      let data: { type?: string; event?: string; data?: Record<string, string> };
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'CANCEL') return fail('WhatsApp signup was closed before finishing.');
      if (data.event === 'ERROR') return fail(data.data?.error_message ?? 'WhatsApp signup reported an error.');
      if (data.data?.waba_id && data.data?.phone_number_id) {
        session = { wabaId: data.data.waba_id, phoneNumberId: data.data.phone_number_id };
        finish();
      }
    };

    const timer = window.setTimeout(() => fail('WhatsApp signup timed out. Try again.'), 10 * 60 * 1000);
    window.addEventListener('message', onMessage);

    // The SDK rejects async callbacks, so keep this one synchronous.
    fb.login(
      (response) => {
        const authCode = response.authResponse?.code;
        if (!authCode) return fail('WhatsApp signup was cancelled.');
        code = authCode;
        // Session info normally arrives first; allow a short grace period if it does not.
        window.setTimeout(() => (session ? finish() : fail('Meta did not return the selected WhatsApp number. Finish every step in the popup.')), 3000);
        finish();
      },
      {
        config_id: config.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: '3' },
      },
    );
  });
}
