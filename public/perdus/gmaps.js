/*
 * Tout ce qui touche à l'API Google Maps : chargement, vue de rue, carte et repères.
 * Une seule vue et une seule carte par page, car Google facture chaque création.
 */
/* global google */

let loading = null;

export function loadGoogle(key) {
  loading ||= new Promise((resolve, reject) => {
    window.gm_authFailure = () => window.dispatchEvent(new Event('perdus-auth-failure'));
    window.__perdusReady = () => resolve();
    const script = document.createElement('script');
    const query = new URLSearchParams({ key, v: 'quarterly', language: 'fr', loading: 'async', callback: '__perdusReady' });
    script.src = `https://maps.googleapis.com/maps/api/js?${query}`;
    script.async = true;
    script.onerror = () => { loading = null; script.remove(); reject(new Error('Google Maps ne répond pas. Un bloqueur de publicité, peut-être ?')); };
    document.head.appendChild(script);
  });
  return loading;
}

export class StreetView {
  constructor(container, { onReady, onBroken }) {
    this.container = container;
    this.onReady = onReady;
    this.onBroken = onBroken;
    this.start = null;
    this.pending = false;
    this.pano = new google.maps.StreetViewPanorama(container, {
      visible: true,
      // L'adresse et les noms de rue incrustés donneraient la réponse.
      addressControl: false, showRoadLabels: false, fullscreenControl: false, enableCloseButton: false,
      motionTracking: false, motionTrackingControl: false, imageDateControl: false,
      panControl: true, panControlOptions: { position: google.maps.ControlPosition.LEFT_BOTTOM },
      zoomControl: true, zoomControlOptions: { position: google.maps.ControlPosition.LEFT_BOTTOM }
    });
    this.pano.addListener('status_changed', () => this.check());
    this.pano.addListener('pano_changed', () => this.check());
  }

  show(panoId, move) {
    this.start = panoId;
    this.pending = true;
    const free = move === 'libre';
    this.container.classList.toggle('is-fixed', move === 'fixe');
    this.pano.setOptions({
      linksControl: free, clickToGo: free, disableDoubleClickZoom: !free, keyboardShortcuts: free,
      scrollwheel: move !== 'fixe', panControl: move !== 'fixe', zoomControl: move !== 'fixe'
    });
    this.pano.setPano(panoId);
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.fail(), 12000);
    this.check();
  }

  check() {
    if (!this.pending || this.pano.getPano() !== this.start) return;
    const status = this.pano.getStatus();
    if (status === 'OK') {
      this.pending = false;
      clearTimeout(this.watchdog);
      this.face();
      this.onReady();
    } else if (status) {
      this.fail();
    }
  }

  fail() {
    if (!this.pending) return;
    this.pending = false;
    clearTimeout(this.watchdog);
    this.onBroken();
  }

  /** Regarde dans l'axe de la prise de vue : le long de la rue plutôt que vers un mur. */
  face() {
    const pov = this.pano.getPhotographerPov();
    this.pano.setPov({ heading: (pov && pov.heading) || 0, pitch: 0 });
    this.pano.setZoom(0);
  }

  backToStart() {
    if (this.start) { this.pano.setPano(this.start); this.face(); }
  }

  stop() {
    this.pending = false;
    clearTimeout(this.watchdog);
  }
}

export class WorldMap {
  constructor(container, { onPick }) {
    this.map = new google.maps.Map(container, {
      center: { lat: 20, lng: 5 }, zoom: 1, minZoom: 1, disableDefaultUI: true, zoomControl: true, scaleControl: true,
      clickableIcons: false, keyboardShortcuts: false, gestureHandling: 'greedy', draggableCursor: 'crosshair'
    });
    this.items = [];
    this.pin = null;
    this.Marker = markerClass();
    this.map.addListener('click', (e) => onPick({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
  }

  marker(point, options) {
    const m = new this.Marker(point, options);
    m.setMap(this.map);
    return m;
  }

  setPin(point, color) {
    if (this.pin) this.pin.setMap(null);
    this.pin = point ? this.marker(point, { color }) : null;
  }

  clear() {
    this.setPin(null);
    this.items.forEach((i) => i.setMap(null));
    this.items = [];
  }

  reset() {
    this.clear();
    this.map.setCenter({ lat: 20, lng: 5 });
    this.map.setZoom(1);
  }

  /** Affiche une ou plusieurs manches : le lieu, les repères et les traits qui les relient. */
  showResults(results, padding) {
    this.clear();
    const bounds = new google.maps.LatLngBounds();
    for (const r of results) {
      const target = { lat: r.target.lat, lng: r.target.lng };
      bounds.extend(target);
      for (const g of r.guesses) {
        if (!g.pin) continue;
        bounds.extend(g.pin);
        this.items.push(new google.maps.Polyline({
          map: this.map, path: [g.pin, target], geodesic: true, strokeOpacity: 0, clickable: false,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.85, strokeColor: '#1A1A1D', scale: 2 }, offset: '0', repeat: '9px' }]
        }));
        this.items.push(this.marker(g.pin, { color: g.color, label: g.name }));
      }
      this.items.push(this.marker(target, { target: true, label: results.length > 1 ? `${r.n}` : '' }));
    }
    this.map.fitBounds(bounds, padding);
    google.maps.event.addListenerOnce(this.map, 'idle', () => { if (this.map.getZoom() > 13) this.map.setZoom(13); });
  }
}

/** Repère en HTML. La classe dépend de l'API, elle n'est donc définie qu'une fois celle-ci chargée. */
function markerClass() {
  return class extends google.maps.OverlayView {
    constructor(point, { color, label, target }) {
      super();
      this.point = new google.maps.LatLng(point);
      this.node = document.createElement('div');
      this.node.className = target ? 'pd-pin pd-pin--target' : 'pd-pin';
      if (color) this.node.style.setProperty('--pin', color);
      if (label) {
        const text = document.createElement('span');
        text.textContent = label;
        this.node.appendChild(text);
      }
    }

    onAdd() { this.getPanes().floatPane.appendChild(this.node); }

    draw() {
      const p = this.getProjection().fromLatLngToDivPixel(this.point);
      if (!p) return;
      this.node.style.left = `${p.x}px`;
      this.node.style.top = `${p.y}px`;
    }

    onRemove() { this.node.remove(); }
  };
}
