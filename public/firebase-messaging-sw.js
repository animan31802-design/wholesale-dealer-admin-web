/* Firebase Cloud Messaging service worker — shows "New order" notifications when the
 * admin / packing page is closed or in the background.
 * The Firebase config is passed in the URL by src/lib/pushNotifications.ts so no keys are
 * hard-coded here. Keep the SDK version in step with the "firebase" version in package.json. */
importScripts("https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js");

const p = new URL(self.location.href).searchParams;
firebase.initializeApp({
  apiKey:            p.get("apiKey"),
  authDomain:        p.get("authDomain"),
  projectId:         p.get("projectId"),
  storageBucket:     p.get("storageBucket"),
  messagingSenderId: p.get("messagingSenderId"),
  appId:             p.get("appId"),
});

// Messages that carry a "notification" block are displayed by the browser automatically and
// clicking opens the link set by the server (/orders). Initialising messaging is all we need.
firebase.messaging();
