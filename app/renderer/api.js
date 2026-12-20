// Client HTTP del motore locale.
export class Api {
  constructor(url, token) { this.url = url; this.token = token; }

  async req(method, path, body) {
    const r = await fetch(this.url + path, {
      method,
      headers: { 'X-KSB-Token': this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      let msg = `${r.status}`;
      try { msg = (await r.json()).detail || msg; } catch { /* */ }
      throw new Error(msg);
    }
    return r.status === 204 ? null : r.json();
  }
  get(p) { return this.req('GET', p); }
  post(p, b) { return this.req('POST', p, b || {}); }
  patch(p, b) { return this.req('PATCH', p, b); }
  del(p) { return this.req('DELETE', p); }

  media(path) { return `${this.url}${path}${path.includes('?') ? '&' : '?'}token=${this.token}`; }
  file(songId, name) { return this.media(`/library/${songId}/files/${name}`); }
  preview(videoId) { return this.media(`/preview/${videoId}`); }
  async arrayBuffer(path) {
    const r = await fetch(this.url + path, { headers: { 'X-KSB-Token': this.token } });
    if (!r.ok) throw new Error(`${r.status}`);
    return r.arrayBuffer();
  }
}
