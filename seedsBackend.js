class SeedsBackendClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.accessToken = null;
    this.refreshToken = localStorage.getItem('seeds_refresh_token') || null;
    this.user = JSON.parse(localStorage.getItem('seeds_user') || 'null');
    this._refreshPromise = null;
  }

  _saveSession(data) {
    this.accessToken = data.access_token;
    this.refreshToken = data.refresh_token;
    this.user = { id: data.user_id, username: data.username };
    localStorage.setItem('seeds_refresh_token', this.refreshToken);
    localStorage.setItem('seeds_user', JSON.stringify(this.user));
  }

  clearSession() {
    this.accessToken = null;
    this.refreshToken = null;
    this.user = null;
    localStorage.removeItem('seeds_refresh_token');
    localStorage.removeItem('seeds_user');
  }

  async _refreshAccessToken() {
    if (!this.refreshToken) return false;
    if (this._refreshPromise) return this._refreshPromise;

    this._refreshPromise = (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: this.refreshToken }),
        });
        if (!res.ok) {
          this.clearSession();
          return false;
        }
        const data = await res.json();
        this._saveSession(data);
        return true;
      } catch {
        return false;
      } finally {
        this._refreshPromise = null;
      }
    })();

    return this._refreshPromise;
  }

  async request(path, { method = 'GET', body = null, auth = true, _retry = true } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth && this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    let res;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : null,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 && auth && _retry && this.refreshToken) {
      const refreshed = await this._refreshAccessToken();
      if (refreshed) {
        return this.request(path, { method, body, auth, _retry: false });
      }
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(text || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    if (res.status === 204) return null;
    return res.json();
  }

  async register(username, email, password) {
    const data = await this.request('/api/v1/auth/register', {
      method: 'POST',
      auth: false,
      body: { username, email, password },
    });
    this._saveSession(data);
    return this.user;
  }

  async login(email, password) {
    const data = await this.request('/api/v1/auth/login', {
      method: 'POST',
      auth: false,
      body: { email, password, device_info: navigator.userAgent.slice(0, 200) },
    });
    this._saveSession(data);
    return this.user;
  }

  async logout() {
    try {
      if (this.refreshToken) {
        await this.request('/api/v1/auth/logout', {
          method: 'POST',
          auth: false,
          body: { refresh_token: this.refreshToken },
        });
      }
    } finally {
      this.clearSession();
    }
  }

  async ensureAuth() {
    if (this.accessToken) return true;
    if (this.refreshToken) return this._refreshAccessToken();
    return false;
  }

  async pullSave() {
    if (!(await this.ensureAuth())) return null;
    const data = await this.request('/api/v1/save');
    return {
      state: JSON.parse(data.payload_json || '{}'),
      version: Number(data.version || 1),
    };
  }

  async pushSave(stateObj, version) {
    if (!(await this.ensureAuth())) return { skipped: true };
    try {
      return await this.request('/api/v1/save', {
        method: 'PUT',
        body: {
          payload_json: JSON.stringify(stateObj),
          version: Number(version || 1),
        },
      });
    } catch (err) {
      if (err.status === 409) {
        // Сервер має новішу версію сейву — підтягуємо й вирішуємо конфлікт у грі
        const remote = await this.pullSave();
        return { conflict: true, remote };
      }
      throw err;
    }
  }

  async submitScore(score) {
    if (!(await this.ensureAuth())) return null;
    return this.request('/api/v1/scores', {
      method: 'POST',
      body: { score: Math.max(0, Math.floor(score)) },
    });
  }

  async getLeaderboard(limit = 50) {
    return this.request(`/api/v1/leaderboard?limit=${limit}`, { auth: false });
  }
}
