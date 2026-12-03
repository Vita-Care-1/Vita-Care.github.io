
(() => {
  'use strict';

  const session = { user: null, ready: null, refresh: refreshSession };
  window.VitaCareAuth = session;

  const menuButton = document.getElementById('menuToggle');
  const navLinks = document.getElementById('navLinks');
  if (menuButton && navLinks) {
    menuButton.addEventListener('click', () => {
      const expanded = navLinks.classList.toggle('active');
      menuButton.textContent = expanded ? '✕' : '☰';
      menuButton.setAttribute('aria-expanded', String(expanded));
    });
  }

  const dropdown = document.getElementById('dropdownBtn');
  const dropdownButton = dropdown?.querySelector('.dropdown-toggle');
  if (dropdown && dropdownButton) {
    dropdownButton.addEventListener('click', () => {
      const expanded = dropdown.classList.toggle('open');
      dropdownButton.setAttribute('aria-expanded', String(expanded));
    });
  }

  function showAlert(message, type = 'error') {
    const box = document.getElementById('alertBox');
    if (!box) return;
    box.textContent = message;
    box.classList.remove('alert-error', 'alert-success');
    box.classList.add(type === 'success' ? 'alert-success' : 'alert-error', 'is-visible');
    box.setAttribute('role', 'status');
  }

  function updateAccountUI() {
    const user = session.user;
    const form = document.getElementById('authFormContainer');
    const profile = document.getElementById('sessionProfile');
    if (form) form.hidden = Boolean(user);
    if (profile) profile.hidden = !user;
    const name = document.getElementById('sessionUserName');
    const gmail = document.getElementById('sessionUserGmail');
    if (name) name.textContent = user?.name || '';
    if (gmail) gmail.textContent = user ? `${user.gmail} | Cuenta ID: ${user.account}` : '';
    const accountButton = document.getElementById('userStatusBtn');
    if (accountButton) accountButton.textContent = user ? `👤 ${user.name.split(' ')[0]}` : '🔑 Mi Cuenta';
  }

  async function apiRequest(endpoint, data) {
    let response;
    try {
      response = await fetch(endpoint, {
        method: data === undefined ? 'GET' : 'POST',
        headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: data === undefined ? undefined : JSON.stringify(data)
      });
    } catch {
      throw new Error('No se pudo conectar al servidor. Abre VitaCare desde http://localhost:3000 o desde su sitio publicado.');
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No se pudo completar la solicitud.');
    return result;
  }

  async function refreshSession() {
    try {
      const result = await apiRequest('/api/session');
      session.user = result.user || null;
    } catch {
      session.user = null;
    }
    updateAccountUI();
    document.dispatchEvent(new CustomEvent('vitacare:session', { detail: session.user }));
    return session.user;
  }

  async function submitForm(form, endpoint, payload, successText, nextPage) {
    const submit = form.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      const original = submit?.textContent || '';
      if (submit) submit.textContent = endpoint.includes('login') ? 'Comprobando datos…' : 'Guardando cuenta…';
      const result = await apiRequest(endpoint, payload);
      if (result.user) {
        session.user = result.user;
        updateAccountUI();
        document.dispatchEvent(new CustomEvent('vitacare:session', { detail: result.user }));
      }
      showAlert(successText, 'success');
      form.reset();
      if (nextPage) setTimeout(() => { location.href = nextPage; }, 1100);
    } catch (error) {
      showAlert(error.message);
    } finally {
      if (submit) { submit.disabled = false; submit.textContent = endpoint.includes('login') ? 'Ingresar a mi Cuenta' : 'Registrar Usuario'; }
    }
  }

  const registerForm = document.getElementById('registerForm');
  if (registerForm) registerForm.addEventListener('submit', e => {
    e.preventDefault();
    submitForm(registerForm, '/api/register', {
      account: document.getElementById('regAccount').value.trim(),
      name: document.getElementById('regName').value.trim(),
      birthDate: document.getElementById('regBirthDate').value,
      gmail: document.getElementById('regGmail').value.trim().toLowerCase(),
      password: document.getElementById('regPassword').value
    }, '¡Cuenta creada! Ya puedes iniciar sesión.', 'login.html');
  });

  const loginForm = document.getElementById('loginForm');
  if (loginForm) loginForm.addEventListener('submit', e => {
    e.preventDefault();
    submitForm(loginForm, '/api/login', {
      name: document.getElementById('loginName').value.trim(),
      gmail: document.getElementById('loginGmail').value.trim().toLowerCase(),
      password: document.getElementById('loginPassword').value
    }, '¡Bienvenido! Has iniciado sesión correctamente.');
  });

  document.querySelectorAll('[data-logout]').forEach(button => {
    button.addEventListener('click', async () => {
      try {
        await apiRequest('/api/logout', {});
        session.user = null;
        updateAccountUI();
        document.dispatchEvent(new CustomEvent('vitacare:session', { detail: null }));
        showAlert('Sesión cerrada correctamente.', 'success');
      } catch (error) {
        showAlert(error.message);
      }
    });
  });

  document.querySelectorAll('[data-toggle-password]').forEach(button => {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.togglePassword);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? 'Ocultar' : 'Mostrar';
      button.setAttribute('aria-pressed', String(show));
      button.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
    });
  });
  const passwordField = document.getElementById('regPassword');
  passwordField?.addEventListener('input', () => {
    const p = passwordField.value;
    const score = [p.length >= 8, p.length >= 12, /[a-z]/.test(p) && /[A-Z]/.test(p), /\d/.test(p), /[^\w]/.test(p)].filter(Boolean).length;
    const bar = document.getElementById('passwordStrengthBar');
    const label = document.getElementById('passwordStrengthLabel');
    if (bar) { bar.style.width = `${score * 20}%`; bar.dataset.level = String(score); }
    if (label) label.textContent = !p ? 'Usa al menos 8 caracteres.' : score <= 2 ? 'Contraseña débil' : score <= 3 ? 'Contraseña intermedia' : 'Contraseña más segura';
  });

  localStorage.removeItem('vitacare_active_session');
  session.ready = refreshSession();
})();
