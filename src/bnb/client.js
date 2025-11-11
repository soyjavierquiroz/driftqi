'use strict';

/**
 * Cliente BNB — Esqueleto con modo SIMULATE
 * - Lee config desde env o desde el constructor.
 * - Cachea token en memoria.
 * - Métodos: generateQR, getQRStatus.
 *
 * En modo SIMULATE (por defecto) no llama a ningún endpoint externo.
 * Para producción, define todas las variables BNB_* y pon BNB_SIMULATE=false.
 */

const axios = require('axios');
const crypto = require('crypto');

function genId(prefix = 'bnbqr') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

class BnbClient {
  constructor(cfg = {}) {
    this.baseURL = cfg.baseURL || process.env.BNB_BASE_URL || '';
    this.clientId = cfg.clientId || process.env.BNB_CLIENT_ID || '';
    this.clientSecret = cfg.clientSecret || process.env.BNB_CLIENT_SECRET || '';
    this.accountId = cfg.accountId || process.env.BNB_ACCOUNT_ID || '';
    this.authorizationId = cfg.authorizationId || process.env.BNB_AUTHORIZATION_ID || '';
    this.routeToken = cfg.routeToken || process.env.BNB_ROUTE_TOKEN || '';         // p.ej. "/Security/Token"
    this.routeQRCreate = cfg.routeQRCreate || process.env.BNB_ROUTE_QR_CREATE || ''; // p.ej. "/Payments/QR/Create"
    this.routeQRStatus = cfg.routeQRStatus || process.env.BNB_ROUTE_QR_STATUS || ''; // p.ej. "/Payments/QR/Status"
    this.simulate = String(cfg.simulate ?? process.env.BNB_SIMULATE ?? 'true').toLowerCase() !== 'false';
    this.insecureTLS = String(cfg.insecureTLS ?? process.env.BNB_INSECURE ?? 'false').toLowerCase() === 'true';

    this._token = null;
    this._tokenExpTs = 0;

    // Axios
    this.http = axios.create({
      baseURL: this.baseURL || undefined,
      timeout: 15000,
      // Permite desactivar verificación TLS si BNB dev usa certs self-signed (solo dev):
      httpsAgent: this.insecureTLS ? new (require('https').Agent)({ rejectUnauthorized: false }) : undefined
    });
  }

  isConfigured() {
    return Boolean(
      this.baseURL &&
      this.clientId &&
      this.clientSecret &&
      this.accountId &&
      this.authorizationId &&
      this.routeToken &&
      this.routeQRCreate &&
      this.routeQRStatus
    );
  }

  // --- Token simple con cache en memoria ---
  async getToken() {
    if (this.simulate || !this.isConfigured()) {
      // Simulado: devolvemos un token fake
      return { token: `sim_${genId('tok')}`, expiresAt: new Date(Date.now() + 55 * 60 * 1000).toISOString() };
    }
    if (Date.now() < this._tokenExpTs - 10_000 && this._token) {
      return { token: this._token, expiresAt: new Date(this._tokenExpTs).toISOString() };
    }

    const payload = {
      accountId: this.accountId,
      authorizationId: this.authorizationId,
      clientId: this.clientId,
      clientSecret: this.clientSecret
    };

    const { data } = await this.http.post(this.routeToken, payload);
    // Ajusta según el contrato real del banco (por ejemplo { token, expiresIn })
    const token = data.token || data.access_token;
    const expiresInSec = Number(data.expiresIn || data.expires_in || 3300); // fallback ~55min
    if (!token) throw new Error('BNB token vacío');

    this._token = token;
    this._tokenExpTs = Date.now() + (expiresInSec * 1000);
    return { token, expiresAt: new Date(this._tokenExpTs).toISOString() };
  }

  /**
   * Generar QR
   * @param {Object} params
   * @param {number} params.amount
   * @param {string} params.currency
   * @param {boolean} params.singleUse
   * @param {string} params.gloss
   * @param {string|null} params.expirationDate  e.g. '2025-12-31'
   * @param {string|null} params.destinationAccountId
   */
  async generateQR(params) {
    const {
      amount,
      currency = 'BOB',
      singleUse = true,
      gloss = '',
      expirationDate = null,
      destinationAccountId = null
    } = params || {};

    if (this.simulate || !this.isConfigured()) {
      const id = genId('bnb');
      // Placeholder de imagen (no es un PNG real; suficiente para el MVP)
      const imageBase64 = Buffer.from(`QR:${id}:${amount}:${currency}`).toString('base64');
      return {
        id,
        statusId: 1,      // 1=No usado (simulado)
        statusText: 'No usado',
        amount,
        currency,
        singleUse,
        gloss,
        expirationDate,
        destinationAccountId,
        imageBase64
      };
    }

    const { token } = await this.getToken();
    const headers = { Authorization: `Bearer ${token}` };
    const body = {
      amount,
      currency,
      singleUse,
      gloss,
      expirationDate,
      destinationAccountId
    };

    const { data } = await this.http.post(this.routeQRCreate, body, { headers });
    // Ajusta a la respuesta real del banco
    return {
      id: data.id || data.qrId || data.QRId,
      statusId: data.statusId ?? 1,
      statusText: data.statusText || 'No usado',
      amount: data.amount ?? amount,
      currency: data.currency ?? currency,
      imageBase64: data.imageBase64 || data.qrBase64 || null
    };
  }

  /**
   * Obtener estado del QR
   * @param {string} id
   */
  async getQRStatus(id) {
    if (this.simulate || !this.isConfigured()) {
      // Alterna a usado si el hash cae par (solo para test)
      const used = crypto.createHash('md5').update(id).digest()[0] % 2 === 0;
      return { id, statusId: used ? 2 : 1, statusText: used ? 'Usado' : 'No usado', voucherId: used ? `V-${id.slice(-6)}` : null };
    }

    const { token } = await this.getToken();
    const headers = { Authorization: `Bearer ${token}` };
    const url = `${this.routeQRStatus}`; // si requiere ?id=xxx o body, ajusta acá
    const { data } = await this.http.get(url, { headers, params: { id } });
    // Ajusta a la respuesta real del banco
    return {
      id,
      statusId: data.statusId,
      statusText: data.statusText || null,
      voucherId: data.voucherId || data.VoucherId || null
    };
  }
}

module.exports = { BnbClient };
