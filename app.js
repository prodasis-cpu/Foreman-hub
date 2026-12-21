/* Foreman Hub · installable app (PWA)
 * The page itself still comes from Google Apps Script (one source: edit Hub.html there, deploy, every phone gets it).
 * This file:
 *  1. loads the Hub page from Apps Script and keeps a copy on the phone (opens without internet),
 *  2. replaces google.script.run with calls to the Apps Script JSON API (doPost),
 *  3. keeps reports made without internet in a queue on the phone and sends them when the internet is back.
 */
(function () {
  var API = 'https://script.google.com/macros/s/AKfycbzZJJ1EQfWK-XdeF3DqSNwDckANU5j-tATz97lBzq8yaqrtAWoOvdHin3f_aXtoev22vw/exec';
  var QUEUE_FNS = ['submitReport', 'submitTeamReport', 'submitPicking', 'submitSafety']; // only these wait offline
  var HTML_KEY = 'fh_app_html';

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});

  // ---------- offline queue (IndexedDB: photos are too big for localStorage)
  function db() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('fh_queue', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('q', {keyPath: 'id', autoIncrement: true}); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(mode, work) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction('q', mode), out = work(t.objectStore('q'));
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : undefined); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  function qAdd(item) { return tx('readwrite', function (s) { return s.add(item); }); }
  function qAll() { return tx('readonly', function (s) { return s.getAll(); }); }
  function qDel(id) { return tx('readwrite', function (s) { return s.delete(id); }); }

  // ---------- API call
  function post(fn, args) {
    return fetch(API, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'}, // simple request: no CORS preflight
      body: JSON.stringify({fn: fn, args: args}),
      redirect: 'follow'
    }).then(function (r) {
      if (!r.ok) throw new Error('NetworkError ' + r.status);
      return r.json();
    }).then(function (j) {
      if (!j.ok) { var e = new Error(j.error); e.server = true; throw e; }
      return j.data;
    });
  }

  // ---------- google.script.run replacement (same API the Hub page already uses)
  function runner(ok, fail) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return runner(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
        if (name === 'withUserObject') return function () { return runner(ok, fail); };
        return function () {
          var args = Array.prototype.slice.call(arguments);
          post(name, args).then(function (d) { if (ok) ok(d); }, function (e) {
            if (!e.server && QUEUE_FNS.indexOf(name) >= 0) {
              qAdd({fn: name, args: args, at: Date.now()}).then(function () {
                badge();
                if (fail) fail(new Error('Saved on this phone (no internet). It will be sent automatically when the internet is back.'));
              }, function () { if (fail) fail(e); });
              return;
            }
            if (fail) fail(e.server ? e : new Error('NetworkError: ' + e.message));
          });
        };
      }
    });
  }
  // the Hub page (in the frame below) uses this as google.script.*
  function urlParams() {
    var p = {}, ps = {};
    new URLSearchParams(location.search).forEach(function (v, k) { if (!(k in p)) p[k] = v; (ps[k] = ps[k] || []).push(v); });
    return {parameter: p, parameters: ps, hash: location.hash.replace(/^#/, '')};
  }
  window.__fhGoogle = {script: {
    run: runner(null, null),
    url: {getLocation: function (cb) { setTimeout(function () { cb(urlParams()); }, 0); }},
    history: {push: function () {}, replace: function () {}, setChangeHandler: function () {}},
    host: {close: function () {}, setHeight: function () {}, setWidth: function () {}, origin: location.origin, editor: {focus: function () {}}}
  }};

  // ---------- phone notifications (Firebase Cloud Messaging) · the Hub calls parent.fhPush.enable(token)
  // This config is public by design (it only identifies the Firebase project); sending needs the owner's Google sign-in on the server.
  var FB = {apiKey: 'AIzaSyCKwsrn79na4SQmB38koXJnWBIucofy4j8', authDomain: 'foreman-hub-30daf.firebaseapp.com', projectId: 'foreman-hub-30daf',
    storageBucket: 'foreman-hub-30daf.firebasestorage.app', messagingSenderId: '180921932091', appId: '1:180921932091:web:8a86d203d725a8ce8fff1e'};
  var VAPID = 'BB4RVPogodW7rliwrMFh-uhiIFv5azrek6GRw-dhfOaN4CVsRBEfpQUq65ub7SiMdYDqKMmErc6AH9ckyOTH2So';
  var FB_JS = 'https://www.gstatic.com/firebasejs/10.12.2/';
  function loadScript(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load ' + src)); }; document.head.appendChild(s); });
  }
  var fbReady = null;
  function fbMessaging() {
    if (!fbReady) fbReady = loadScript(FB_JS + 'firebase-app-compat.js').then(function () { return loadScript(FB_JS + 'firebase-messaging-compat.js'); })
      .then(function () { if (!firebase.apps.length) firebase.initializeApp(FB); return firebase.messaging(); });
    return fbReady;
  }
  window.fhPush = {
    enable: function (sessionToken) {
      if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window))
        return Promise.reject(new Error('This phone cannot get notifications here. On iPhone: Share → Add to Home Screen, then open the app from the Home Screen.'));
      return Notification.requestPermission().then(function (p) {
        if (p !== 'granted') throw new Error('Notifications were not allowed');
        return Promise.all([fbMessaging(), navigator.serviceWorker.ready]);
      }).then(function (a) {
        return a[0].getToken({vapidKey: VAPID, serviceWorkerRegistration: a[1]});
      }).then(function (t) {
        if (!t) throw new Error('No phone token');
        return post('savePushToken', [sessionToken, t, navigator.userAgent]);
      });
    }
  };

  // ---------- send the queue
  var flushing = false;
  function flush() {
    if (flushing || !navigator.onLine) return;
    flushing = true;
    qAll().then(function (items) {
      return (items || []).reduce(function (p, it) {
        return p.then(function () {
          return post(it.fn, it.args).then(function () { return qDel(it.id); }, function (e) {
            if (e.server) return qDel(it.id).then(function () { toast('A saved report was refused: ' + e.message); });
            throw e; // still offline: try again later
          });
        });
      }, Promise.resolve());
    }).then(function () { toastIfSent(); }, function () {}).then(function () { flushing = false; badge(); });
  }
  var before = 0;
  function toastIfSent() { if (before > 0) toast(before + ' saved report(s) sent ✓'); before = 0; }
  function badge() {
    qAll().then(function (items) {
      var n = (items || []).length, el = document.getElementById('fhQueue');
      before = n;
      if (!n) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('button');
        el.id = 'fhQueue';
        el.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:99999;border:0;border-radius:20px;padding:9px 14px;background:#E3A33B;color:#1C2230;font:700 13px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.25)';
        el.onclick = flush;
        document.body.appendChild(el);
      }
      el.textContent = '⏳ ' + n + ' report(s) waiting for internet · tap to send';
    }).catch(function () {});
  }
  function toast(msg) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:99999;background:#1C2230;color:#fff;padding:10px 16px;border-radius:12px;font:600 13px system-ui;max-width:90vw';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 4000);
  }
  window.addEventListener('online', flush);
  setInterval(flush, 60000);

  // ---------- load the Hub page
  // The Hub page runs in a full-screen frame of this same site (it starts exactly as it does inside Apps Script).
  function boot(html) {
    var inject = '<script>window.google = parent.__fhGoogle;<\/script>';
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function (m) { return m + inject; }) : inject + html;
    if (!/name=["']?viewport/i.test(html)) html = html.replace(inject, inject + '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">');
    var f = document.createElement('iframe');
    f.title = 'Foreman Hub';
    f.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;border:0;background:#F4F5F7';
    f.srcdoc = html;
    var bootEl = document.getElementById('boot');
    if (bootEl) bootEl.remove();
    document.body.style.margin = '0';
    document.body.appendChild(f);
    setTimeout(function () { badge(); flush(); }, 1500);
  }
  function msg(t) { var m = document.getElementById('bootMsg'); if (m) m.textContent = t; }

  fetch(API + '?view=app', {redirect: 'follow'}).then(function (r) {
    if (!r.ok) throw new Error(r.status);
    return r.text();
  }).then(function (html) {
    try { localStorage.setItem(HTML_KEY, html); } catch (e) {}
    boot(html);
  }).catch(function () {
    var saved = null;
    try { saved = localStorage.getItem(HTML_KEY); } catch (e) {}
    if (saved) boot(saved);
    else msg('No internet. Open the app once with internet first.');
  });
})();
