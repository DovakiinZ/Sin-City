import "./polyfills";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { captureTouch } from "./lib/tracking";

// Record where this visit came from (referrer / UTM) before any redirect can drop it.
captureTouch();

// Unregister any lingering service workers that might intercept and hang fetch requests
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(function (registrations) {
    for (let registration of registrations) {
      registration.unregister()
    }
  }).catch(function (err) {
    console.log('Service Worker registration failed: ', err);
  });
}

// Production: nothing is written to the browser console — no logs, no error
// objects, no stack traces — so a visitor with DevTools open learns nothing
// about the app's internals from it. (`npm run dev` still prints everything.)
if (!import.meta.env.DEV) {
  const noop = () => {};
  for (const method of [
    'log', 'warn', 'info', 'debug', 'error', 'trace', 'table', 'dir', 'dirxml',
    'group', 'groupCollapsed', 'groupEnd', 'count', 'time', 'timeEnd', 'timeLog', 'assert',
  ] as const) {
    (console as unknown as Record<string, unknown>)[method] = noop;
  }
  // Uncaught errors and rejected promises are printed by the browser itself,
  // not through console.*; cancelling the event stops that.
  window.addEventListener('error', (event) => event.preventDefault());
  window.addEventListener('unhandledrejection', (event) => event.preventDefault());
}

createRoot(document.getElementById("root")!).render(<App />);
