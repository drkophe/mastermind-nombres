'use strict';

/*
 * Recherche d'un panorama par le service de métadonnées de Street View (non facturé par Google).
 */
const ENDPOINT = 'https://maps.googleapis.com/maps/api/streetview/metadata';

class StreetViewError extends Error {}

function createLookup({ key, fetchImpl = fetch, timeoutMs = 6000 }) {
  return async function lookup({ lat, lng }, radius) {
    const query = new URLSearchParams({
      location: `${lat.toFixed(6)},${lng.toFixed(6)}`, radius: String(radius), source: 'outdoor', key
    });
    let data;
    try {
      const res = await fetchImpl(`${ENDPOINT}?${query}`, { signal: AbortSignal.timeout(timeoutMs) });
      data = await res.json();
    } catch {
      return null; // réseau : ce candidat est simplement ignoré
    }
    if (data.status === 'REQUEST_DENIED' || data.status === 'OVER_QUERY_LIMIT') {
      // Le détail reste dans les journaux du serveur, jamais chez les joueurs.
      console.error(`[perdus] Street View ${data.status} : ${data.error_message || ''}`);
      throw new StreetViewError(data.status === 'REQUEST_DENIED'
        ? 'Google refuse la clé du serveur : vérifiez sa configuration'
        : 'Quota Google atteint pour le moment');
    }
    // Seules les prises de vue de Google : les photos d'utilisateurs sont souvent isolées, sans déplacement.
    if (data.status !== 'OK' || !data.location || !/google/i.test(data.copyright || '')) return null;
    return { pano: data.pano_id, lat: data.location.lat, lng: data.location.lng, date: data.date || null };
  };
}

module.exports = { createLookup, StreetViewError };
