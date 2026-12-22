(function () {
  'use strict';

  const form = document.getElementById('auth-form');
  const emailInput = document.getElementById('email');
  const passwordInput = document.getElementById('password');
  const errorEl = document.getElementById('auth-error');
  const titleEl = document.getElementById('auth-title');
  const subEl = document.getElementById('auth-sub');
  const submitBtn = document.getElementById('auth-submit');
  const toggleBtn = document.getElementById('toggle-mode');
  const switchText = document.getElementById('auth-switch-text');

  let mode = 'login';
  let captchaRequired = false;
  let captchaSiteKey = '';
  let captchaWidgetId = null;
  let captchaToken = '';

  function showError(message) {
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  }

  function resetCaptcha() {
    captchaToken = '';
    if (captchaWidgetId !== null && window.turnstile) {
      try {
        window.turnstile.reset(captchaWidgetId);
      } catch (err) {
        captchaWidgetId = null;
      }
    }
  }

  function renderCaptcha() {
    if (!captchaRequired || !captchaSiteKey || captchaWidgetId !== null || !window.turnstile) return;
    captchaWidgetId = window.turnstile.render('#captcha', {
      sitekey: captchaSiteKey,
      theme: 'dark',
      size: 'flexible',
      callback: function (token) {
        captchaToken = token;
      },
      'expired-callback': function () {
        captchaToken = '';
      },
      'error-callback': function () {
        captchaToken = '';
      },
    });
  }

  function loadCaptcha() {
    fetch('/api/config')
      .then(function (response) { return response.json(); })
      .then(function (data) {
        const config = (data && data.captcha) || {};
        captchaRequired = Boolean(config.required);
        captchaSiteKey = typeof config.siteKey === 'string' ? config.siteKey : '';
        if (!captchaRequired || !captchaSiteKey) {
          if (captchaRequired && !captchaSiteKey) {
            showError('The human check is not ready. Try again later.');
          }
          return;
        }
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.onload = renderCaptcha;
        script.onerror = function () {
          showError('The human check did not load. Check your connection and reload the page.');
        };
        document.head.appendChild(script);
      })
      .catch(function () {
        // The server check still applies when the page cannot load the config.
      });
  }

  function applyMode() {
    const signup = mode === 'signup';
    titleEl.textContent = signup ? 'Create an account' : 'Log in';
    subEl.textContent = signup
      ? 'Create a parent account for your family. The plan is $4.99 a month after a 7-day free trial.'
      : 'Use the parent account for this family.';
    submitBtn.textContent = signup ? 'Create account' : 'Log in';
    passwordInput.setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
    switchText.textContent = signup ? 'Already have an account?' : 'New here?';
    toggleBtn.textContent = signup ? 'Log in' : 'Create an account';
    errorEl.classList.add('hidden');
  }

  toggleBtn.addEventListener('click', function () {
    mode = mode === 'login' ? 'signup' : 'login';
    applyMode();
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    errorEl.classList.add('hidden');
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) {
      showError('Enter your email and password.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      showError('Use a password with at least 8 characters.');
      return;
    }
    if (captchaRequired) {
      if (!captchaSiteKey) {
        showError('The human check is not ready. Try again later.');
        return;
      }
      if (!captchaToken) {
        showError('Complete the human check, then try again.');
        return;
      }
    }

    submitBtn.disabled = true;
    const label = submitBtn.textContent;
    submitBtn.textContent = mode === 'signup' ? 'Creating account...' : 'Logging in...';
    try {
      const response = await fetch('/api/auth/web-' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: password, captchaToken: captchaToken }),
      });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) {
        throw new Error(data.error || 'Something went wrong. Try again.');
      }
      location.replace('/');
    } catch (err) {
      showError(err && err.message ? err.message : 'Something went wrong. Try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = label;
      resetCaptcha();
    }
  });

  loadCaptcha();
})();
