/* Foreman Hub · service worker
   1. keeps the app shell on the phone so it opens without internet
      (data — reports, orders, KPIs — always comes live from Google Apps Script and is never cached here),
   2. shows phone notifications (Firebase Cloud Messaging) when the app is closed. */
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
firebase.initializeApp({apiKey: 'AIzaSyCKwsrn79na4SQmB38koXJnWBIucofy4j8', authDomain: 'foreman-hub-30daf.firebaseapp.com', projectId: 'foreman-hub-30daf',
  storageBucket: 'foreman-hub-30daf.firebasestorage.app', messagingSenderId: '180921932091', appId: '1:180921932091:web:8a86d203d725a8ce8fff1e'});
firebase.messaging(); // messages with a "notification" part are shown by Firebase; a tap opens the app

var CACHE = 'fh-shell-v3';
var FILES = ['./', './index.html', './app.js', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }));
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin || e.request.method !== 'GET') return; // Google calls go straight to the network
  // network first (gets updates), the saved copy when there is no internet
  e.respondWith(
    fetch(e.request).then(function (r) {
      var copy = r.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
      return r;
    }).catch(function () {
      return caches.match(e.request).then(function (r) { return r || caches.match('./index.html'); });
    })
  );
});
