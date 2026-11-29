// Spotify (unofficial): browse and play your own playlists in this page, save them to your vault, and get
// suggestions from your own lists. No voice control (Spotify Developer Policy III.3), no AI over Spotify content
// (III.14), no server. Login is OAuth with PKCE: no client secret; the token lives in this tab's sessionStorage.
// Written by c.spotify (account C), 29 November 2026.
(() => {
  'use strict';
  const CLIENT_ID = (window.SPOTIFY_CONFIG && window.SPOTIFY_CONFIG.clientId) || '';
  const REDIRECT = location.origin + '/app/';
  const SCOPES = ['streaming', 'user-read-email', 'user-read-private', 'user-read-playback-state',
    'user-modify-playback-state', 'playlist-read-private', 'playlist-read-collaborative', 'user-read-recently-played'];
  const API = 'https://api.spotify.com/v1';
  const $ = (id) => document.getElementById(id);
  const ss = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
    del: (k) => { try { sessionStorage.removeItem(k); } catch { /* */ } } };
  const status = (t) => { $('status').textContent = t; };
  let me = null, deviceId = null, player = null, playlists = [], openList = null, itemsCache = new Map();

  // ---------- PKCE login ----------
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
  async function login() {
    if (!CLIENT_ID) { status('This site has no Spotify app client ID yet: the site owner registers one and adds it to /assets/spotify-config.js.'); return; }
    const verifier = random(64), state = random(16);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    ss.set('sp_verifier', verifier); ss.set('sp_state', state);
    const q = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, scope: SCOPES.join(' '), redirect_uri: REDIRECT,
      code_challenge_method: 'S256', code_challenge: challenge, state });
    location.assign('https://accounts.spotify.com/authorize?' + q);
  }
  async function tokenRequest(body) {
    const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CLIENT_ID, ...body }) });
    if (!r.ok) throw new Error('Spotify refused the login (' + r.status + ').');
    const t = await r.json();
    ss.set('sp_access', t.access_token); ss.set('sp_expires', String(Date.now() + (t.expires_in - 60) * 1000));
    if (t.refresh_token) ss.set('sp_refresh', t.refresh_token);
  }
  async function finishLogin() {
    const p = new URLSearchParams(location.search);
    if (!p.has('code') && !p.has('error')) return;
    history.replaceState(null, '', REDIRECT);
    if (p.get('error')) { status('Login cancelled: ' + p.get('error')); return; }
    if (p.get('state') !== ss.get('sp_state')) { status('Login refused: the state did not match. Try again.'); return; }
    await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: REDIRECT, code_verifier: ss.get('sp_verifier') });
    ss.del('sp_verifier'); ss.del('sp_state');
  }
  async function token() {
    if (Date.now() > +(ss.get('sp_expires') || 0) && ss.get('sp_refresh')) await tokenRequest({ grant_type: 'refresh_token', refresh_token: ss.get('sp_refresh') });
    return ss.get('sp_access');
  }
  function logout() { ['sp_access', 'sp_refresh', 'sp_expires'].forEach(ss.del); if (player) player.disconnect(); location.assign(REDIRECT); }

  // ---------- Web API ----------
  async function api(path, opts = {}) {
    const r = await fetch(path.startsWith('http') ? path : API + path, { ...opts,
      headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (r.status === 204) return null;
    if (r.status === 429) throw new Error('Spotify says too many requests for now. Wait a minute and try again.');
    if (r.status === 403) throw new Error('Spotify refused (403). In development mode, only users on the app\'s allowlist can use it, and playback needs Premium.');
    if (!r.ok) throw new Error('Spotify error ' + r.status + ' on ' + path.replace(API, ''));
    return r.status === 202 ? null : r.json();
  }
  async function all(path) { const out = []; let next = path; while (next) { const page = await api(next); out.push(...page.items); next = page.next; } return out; }
  const trackOf = (entry) => entry && (entry.item || entry.track); // the February 2026 API renamed track to item

  // ---------- the player in this page (Web Playback SDK, Premium only) ----------
  window.onSpotifyWebPlaybackSDKReady = () => {
    if (!ss.get('sp_access')) return;
    player = new window.Spotify.Player({ name: 'Sovereign Website (this tab)', volume: 0.7, getOAuthToken: (cb) => token().then(cb) });
    player.addListener('ready', ({ device_id }) => { deviceId = device_id; status('Ready: playing in this tab.'); });
    player.addListener('not_ready', () => { deviceId = null; status('The player in this tab went offline.'); });
    player.addListener('account_error', () => status('Playback in the page needs a Spotify Premium account.'));
    player.addListener('authentication_error', () => status('Spotify login expired. Log in again.'));
    player.addListener('initialization_error', ({ message }) => status('This browser cannot play Spotify here: ' + message));
    player.addListener('player_state_changed', (s) => {
      const t = s && s.track_window && s.track_window.current_track;
      $('now').textContent = t ? t.name + ' by ' + t.artists.map((a) => a.name).join(', ') : 'Nothing playing.';
      $('toggle').textContent = s && !s.paused ? 'Pause' : 'Play';
    });
    player.connect();
  };
  async function play(body) {
    if (!deviceId) { status('The player in this tab is not ready yet (Premium is needed).'); return; }
    if (player.activateElement) await player.activateElement(); // needed on iOS: playback must follow a tap
    await api('/me/player/play?device_id=' + encodeURIComponent(deviceId), { method: 'PUT', body: JSON.stringify(body) });
  }

  // ---------- rendering ----------
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const spotifyLink = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener', textContent: text });
  function renderPlaylists() {
    const ul = $('playlists'); ul.textContent = '';
    for (const p of playlists) {
      const owned = p.owner && me && p.owner.id === me.id;
      const b = el('button', { type: 'button', className: 'quiet', textContent: 'Open' }); b.addEventListener('click', () => openPlaylist(p));
      const pl = el('button', { type: 'button', textContent: 'Play' }); pl.addEventListener('click', () => play({ context_uri: p.uri }).catch((e) => status(e.message)));
      ul.append(el('li', {}, spotifyLink(p.external_urls.spotify, p.name), ' ', el('span', { className: 'note', textContent: owned || p.collaborative ? '' : '(followed)' }), ' ', pl, ' ', b));
    }
  }
  async function items(p) {
    if (itemsCache.has(p.id)) return itemsCache.get(p.id);
    // Since February 2026 Spotify returns the contents only of playlists you own or collaborate on.
    const list = (await all('/playlists/' + p.id + '/items?limit=50')).map(trackOf).filter((t) => t && t.uri && t.type === 'track');
    itemsCache.set(p.id, list); return list;
  }
  async function openPlaylist(p) {
    openList = p; $('list-h').textContent = p.name; const ol = $('tracks'); ol.textContent = ''; status('Loading ' + p.name + '...');
    try {
      const list = await items(p);
      list.forEach((t, i) => {
        const b = el('button', { type: 'button', className: 'quiet', textContent: 'Play' });
        b.addEventListener('click', () => play({ context_uri: p.uri, offset: { position: i } }).catch((e) => status(e.message)));
        ol.append(el('li', {}, spotifyLink(t.external_urls.spotify, t.name), ' by ' + t.artists.map((a) => a.name).join(', ') + ' ', b));
      });
      status(list.length ? list.length + ' tracks.' : 'Spotify shows the contents only of playlists you own or collaborate on.');
    } catch (e) { status(e.message); }
  }

  // ---------- save to the vault: your own playlists, at your request (Developer Policy III.9) ----------
  async function exportPlaylists() {
    status('Collecting your playlists...');
    try {
      const out = { exported: new Date().toISOString(), source: 'Spotify', account: me.display_name || me.id, playlists: [] };
      for (const p of playlists) {
        const mine = (p.owner && p.owner.id === me.id) || p.collaborative;
        const entry = { name: p.name, uri: p.uri, url: p.external_urls.spotify, description: p.description || '', owner: p.owner && p.owner.display_name };
        if (mine) entry.tracks = (await items(p)).map((t) => ({ name: t.name, artists: t.artists.map((a) => a.name), album: t.album && t.album.name, uri: t.uri }));
        out.playlists.push(entry);
      }
      const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'spotify-playlists-' + out.exported.slice(0, 10) + '.json' });
      document.body.append(a); a.click(); a.remove();
      status('Saved a file of your ' + out.playlists.length + ' playlists. Add it to your vault.');
    } catch (e) { status(e.message); }
  }

  // ---------- suggestions from your own lists (no AI, no Spotify recommendations endpoint) ----------
  async function suggest() {
    const box = $('suggestions'); box.textContent = ''; status('Looking through your playlists...');
    try {
      const recent = new Set(((await api('/me/player/recently-played?limit=50')).items || []).map((x) => x.track && x.track.uri));
      const pool = [];
      for (const p of playlists.filter((p) => (p.owner && p.owner.id === me.id) || p.collaborative)) pool.push(...(await items(p)));
      const fresh = [...new Map(pool.filter((t) => !recent.has(t.uri)).map((t) => [t.uri, t])).values()];
      for (let i = fresh.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [fresh[i], fresh[j]] = [fresh[j], fresh[i]]; }
      const pick = fresh.slice(0, 10);
      if (!pick.length) { status('Nothing to rediscover yet: your own playlists are empty or all recently played.'); return; }
      const play10 = el('button', { type: 'button', textContent: 'Play these 10' }); play10.addEventListener('click', () => play({ uris: pick.map((t) => t.uri) }).catch((e) => status(e.message)));
      box.append(el('p', { className: 'note', textContent: 'From your own playlists, none played recently:' }), play10);
      const ol = el('ol');
      for (const t of pick) {
        const more = el('button', { type: 'button', className: 'quiet', textContent: 'More by ' + t.artists[0].name });
        more.addEventListener('click', () => moreBy(t.artists[0]));
        ol.append(el('li', {}, spotifyLink(t.external_urls.spotify, t.name), ' by ' + t.artists.map((a) => a.name).join(', ') + ' ', more));
      }
      box.append(ol); status('Ten tracks to rediscover.');
    } catch (e) { status(e.message); }
  }
  async function moreBy(artist) {
    try {
      const r = await api('/search?type=track&limit=10&q=' + encodeURIComponent('artist:"' + artist.name + '"'));
      const tracks = (r.tracks && r.tracks.items) || [];
      if (tracks.length) await play({ uris: tracks.map((t) => t.uri) });
      status(tracks.length ? 'Playing ' + tracks.length + ' tracks by ' + artist.name + '.' : 'Nothing found for ' + artist.name + '.');
    } catch (e) { status(e.message); }
  }

  // ---------- start ----------
  $('login').addEventListener('click', login);
  $('logout').addEventListener('click', logout);
  $('export').addEventListener('click', exportPlaylists);
  $('suggest').addEventListener('click', suggest);
  $('toggle').addEventListener('click', () => player && player.togglePlay());
  $('next').addEventListener('click', () => player && player.nextTrack());
  $('prev').addEventListener('click', () => player && player.previousTrack());
  $('volume').addEventListener('input', (e) => player && player.setVolume(e.target.value / 100));
  (async () => {
    try {
      await finishLogin();
      if (!ss.get('sp_access')) { status(CLIENT_ID ? 'Log in with Spotify to start.' : 'Waiting for the site owner to register the Spotify app.'); return; }
      $('signed-out').hidden = true; $('signed-in').hidden = false;
      me = await api('/me');
      $('who').textContent = 'Logged in as ' + (me.display_name || me.id) + (me.product === 'premium' ? ' (Premium).' : ' (not Premium: playback in this page will not work).');
      playlists = await all('/me/playlists?limit=50');
      renderPlaylists();
      const s = el('script', { src: 'https://sdk.scdn.co/spotify-player.js' }); document.body.append(s);
      status('Loaded ' + playlists.length + ' playlists. Starting the player...');
    } catch (e) { status(e.message); }
  })();
})();
