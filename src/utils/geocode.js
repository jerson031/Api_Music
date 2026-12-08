// src/utils/geocode.js
// Dirección a partir de coordenadas (Google Geocoding). Una sola petición,
// con timeout. Si falla devuelve '' para no bloquear la creación del evento.
const reverseGeocode = async (lat, lng) => {
  try {
    const key = process.env.GOOGLE_MAPS_API_KEY;
    if (!key) {
      console.warn('Geocoding: falta GOOGLE_MAPS_API_KEY en las variables de entorno');
      return '';
    }
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${key}&language=es`;
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const data = await response.json();
    if (data.status !== 'OK' || !data.results?.length) {
      // REQUEST_DENIED = clave inválida, restringida o sin la Geocoding API habilitada
      console.warn('Geocoding sin resultado:', data.status, data.error_message || '');
      return '';
    }
    return data.results[0].formatted_address;
  } catch (error) {
    console.warn('Geocoding falló:', error.message);
    return '';
  }
};

module.exports = { reverseGeocode };
