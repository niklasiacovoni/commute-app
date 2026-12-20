// Step 1: an empty shell that proves the app installs, keeps data and can read the phone's location.

export const VERSION = '0.1';

const $ = (id) => document.getElementById(id);

function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// Kept on the phone from the very first opening, to see whether iOS ever clears a home-screen app's data.
function firstOpened() {
  const key = 'firstOpened';
  let value = null;
  try {
    value = localStorage.getItem(key);
    if (!value) {
      value = new Date().toISOString();
      localStorage.setItem(key, value);
    }
  } catch {
    return null;
  }
  return new Date(value);
}

function formatDate(date) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function showOnline() {
  $('f-online').textContent = navigator.onLine ? 'Ansluten' : 'Ingen anslutning';
}

const PLACE_ERRORS = {
  1: 'Du har inte tillåtit plats. Tillåt den för appen i iPhonens inställningar.',
  2: 'Platsen gick inte att läsa just nu.',
  3: 'Det tog för lång tid att hitta platsen. Försök igen.',
};

function testPlace() {
  const out = $('f-place');
  const button = $('b-place');
  out.classList.remove('bad');

  if (!('geolocation' in navigator)) {
    out.textContent = 'Den här webbläsaren kan inte läsa platsen.';
    out.classList.add('bad');
    return;
  }

  button.disabled = true;
  out.textContent = 'Söker…';

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude, accuracy } = position.coords;
      out.textContent = `${latitude.toFixed(5)}, ${longitude.toFixed(5)} (± ${Math.round(accuracy)} m)`;
      button.disabled = false;
    },
    (error) => {
      out.textContent = PLACE_ERRORS[error.code] || 'Platsen gick inte att läsa.';
      out.classList.add('bad');
      button.disabled = false;
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
  );
}

function start() {
  $('f-version').textContent = VERSION;

  const installed = isInstalled();
  $('f-installed').textContent = installed ? 'Ja' : 'Nej, öppnad i webbläsaren';
  $('hint').hidden = installed;

  const first = firstOpened();
  $('f-first').textContent = first ? formatDate(first) : 'Kan inte spara på den här enheten';

  showOnline();
  window.addEventListener('online', showOnline);
  window.addEventListener('offline', showOnline);

  $('b-place').addEventListener('click', testPlace);

  keepOfflineCopy();
}

// The service worker keeps a copy of the app's own files, so it opens without a network.
function keepOfflineCopy() {
  const out = $('f-offline');
  if (!('serviceWorker' in navigator)) {
    out.textContent = 'Nej, stöds inte här';
    return;
  }
  navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => { out.textContent = 'Ja'; })
    .catch(() => { out.textContent = 'Nej, kopian kunde inte sparas'; });
}

start();
